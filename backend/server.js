const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const axios = require('axios');
const fs = require('fs').promises;
const path = require('path');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const dbFile = path.join(__dirname, 'db.json');
let dbData = {
  current: {
    fans: 0,
    timestamp: new Date().toISOString()
  },
  history: []
};

const CACHE_CONFIG = {
  writeDelay: 5000,
  maxBatchSize: 10,
  apiTimeout: 5000,
  heartbeatInterval: 30000,
  minApiInterval: 5000,
  maxApiInterval: 30000,
  reconnectAttempts: 3,
};

let writeQueue = [];
let lastWriteTime = 0;
let writeScheduled = false;
let lastApiCallTime = 0;
let apiCallInterval = CACHE_CONFIG.minApiInterval;
let webSocketHeartbeats = new Map();


function logInfo(message) {
  const timestamp = new Date().toLocaleString('zh-CN');
  console.log(`[${timestamp}] [INFO] ${message}`);
}

function logError(message, error = null) {
  const timestamp = new Date().toLocaleString('zh-CN');
  console.error(`[${timestamp}] [ERROR] ${message}`, error || '');
}

function logWarn(message) {
  const timestamp = new Date().toLocaleString('zh-CN');
  console.warn(`[${timestamp}] [WARN] ${message}`);
}


async function readDB() {
  try {
    try {
      await fs.access(dbFile);
      const data = await fs.readFile(dbFile, 'utf8');
      dbData = JSON.parse(data);
      logInfo(`数据库读取成功，历史记录: ${dbData.history.length} 条`);
    } catch (accessError) {
      logInfo('数据库文件不存在，使用默认数据');
    }
  } catch (error) {
    logError('读取数据库失败', error);
    dbData = {
      current: {
        fans: 0,
        timestamp: new Date().toISOString()
      },
      history: []
    };
  }
}


async function writeDB() {
  try {
    if (writeQueue.length > 0) {
      dbData.history.unshift(...writeQueue);
      if (dbData.history.length > 50) {
        dbData.history = dbData.history.slice(0, 50);
      }
      writeQueue = [];
    }
    await fs.writeFile(dbFile, JSON.stringify(dbData, null, 2));
    lastWriteTime = Date.now();
    logInfo(`数据库写入成功，历史记录: ${dbData.history.length} 条`);
  } catch (error) {
    logError('写入数据库失败', error);
  } finally {
    writeScheduled = false;
  }
}


function scheduleWrite() {
  if (!writeScheduled) {
    writeScheduled = true;
    setTimeout(writeDB, CACHE_CONFIG.writeDelay);
  }
}


app.use(express.static(path.join(__dirname, 'public')));


const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const clients = new Set();


function sendToClient(ws, message) {
  try {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  } catch (error) {
    console.error('发送WebSocket消息失败:', error);
    return false;
  }
}


wss.on('connection', (ws, req) => {
  const clientIp = req.socket.remoteAddress || '未知';
  logInfo(`新的WebSocket客户端连接 (IP: ${clientIp}, 总连接数: ${clients.size + 1})`);
  clients.add(ws);

  const clientId = Date.now() + Math.random();
  const heartbeatInfo = {
    lastPong: Date.now(),
    pingInterval: setInterval(() => {
      if (Date.now() - heartbeatInfo.lastPong > CACHE_CONFIG.heartbeatInterval * 2) {
        logWarn('WebSocket客户端心跳超时，关闭连接');
        clearInterval(heartbeatInfo.pingInterval);
        webSocketHeartbeats.delete(clientId);
        ws.terminate();
      } else {
        sendToClient(ws, { type: 'ping' });
      }
    }, CACHE_CONFIG.heartbeatInterval)
  };
  webSocketHeartbeats.set(clientId, heartbeatInfo);

  sendToClient(ws, {
    type: 'fans_update',
    fans: dbData.current.fans,
    timestamp: dbData.current.timestamp
  });

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'pong') {
        heartbeatInfo.lastPong = Date.now();
      }
    } catch (error) {}
  });

  ws.on('close', (code, reason) => {
    logInfo(`WebSocket客户端断开连接 (代码: ${code}, 原因: ${reason || '正常关闭'}, 剩余连接数: ${clients.size - 1})`);
    clients.delete(ws);
    clearInterval(heartbeatInfo.pingInterval);
    webSocketHeartbeats.delete(clientId);
  });

  ws.on('error', (error) => {
    logError('WebSocket错误', error);
  });
});


function broadcast(message) {
  let disconnectedCount = 0;

  clients.forEach((client) => {
    if (!sendToClient(client, message)) {
      disconnectedCount++;
      clients.delete(client);
    }
  });

  if (disconnectedCount > 0) {
    logWarn(`清理了${disconnectedCount}个断开的WebSocket连接`);
  }
}


function adjustApiInterval(success) {
  if (success) {
    apiCallInterval = Math.max(CACHE_CONFIG.minApiInterval, apiCallInterval - 1000);
  } else {
    apiCallInterval = Math.min(CACHE_CONFIG.maxApiInterval, apiCallInterval + 5000);
  }
  logInfo(`API调用间隔调整为: ${apiCallInterval}ms`);
}


async function fetchWithRetry(url, options, retries = CACHE_CONFIG.reconnectAttempts) {
  try {
    return await axios.get(url, { ...options, timeout: CACHE_CONFIG.apiTimeout });
  } catch (error) {
    if (retries > 0) {
      logWarn(`API请求失败，剩余${retries}次重试...`);
      await new Promise(resolve => setTimeout(resolve, 1000 * (CACHE_CONFIG.reconnectAttempts - retries + 1)));
      return fetchWithRetry(url, options, retries - 1);
    }
    throw error;
  }
}


async function fetchBilibiliFans() {
  const now = Date.now();
  if (now - lastApiCallTime < apiCallInterval && lastApiCallTime > 0) {
    logWarn(`跳过API调用，距离上次调用仅${now - lastApiCallTime}ms`);
    return;
  }

  lastApiCallTime = now;
  const userId = process.env.BILIBILI_UID || '628418331';
  const url = `https://api.bilibili.com/x/relation/stat?vmid=${userId}`;

  try {
    const response = await fetchWithRetry(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36'
      },
      decompress: true
    });

    if (response.data.code === 0) {
      const newFansCount = response.data.data.follower;
      const oldFansCount = dbData.current.fans;
      const timestamp = new Date().toISOString();

      dbData.current = {
        fans: newFansCount,
        timestamp: timestamp
      };

      const historyEntry = {
        fans: newFansCount,
        timestamp: timestamp
      };
      writeQueue.push(historyEntry);

      if (writeQueue.length >= CACHE_CONFIG.maxBatchSize ||
        now - lastWriteTime > CACHE_CONFIG.writeDelay * 2) {
        scheduleWrite();
      }

      adjustApiInterval(true);

      if (newFansCount !== oldFansCount && oldFansCount !== 0) {
        const diff = newFansCount - oldFansCount;
        const diffText = diff > 0 ? `+${diff}` : `${diff}`;
        logInfo(`粉丝数更新: ${oldFansCount.toLocaleString()} → ${newFansCount.toLocaleString()} (${diffText})`);
        broadcast({
          type: 'fans_update',
          fans: newFansCount,
          previous: oldFansCount,
          timestamp: timestamp,
          diff: diff
        });
      } else if (oldFansCount === 0) {
        logInfo(`初始粉丝数获取: ${newFansCount.toLocaleString()}`);
      }
    } else {
      logError(`获取Bilibili粉丝数失败: ${response.data.message || '未知错误'}`);
      adjustApiInterval(false);
    }
  } catch (error) {
    logError('获取Bilibili粉丝数异常', error);
    adjustApiInterval(false);

    if (now - lastWriteTime > CACHE_CONFIG.writeDelay * 3) {
      scheduleWrite();
    }
  }
}


async function fetchBilibiliUserInfo(userId) {
  try {
    const url = `https://api.bilibili.com/x/web-interface/card?mid=${userId}`;
    const response = await fetchWithRetry(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36'
      },
      decompress: true
    });
    return response.data;
  } catch (error) {
    logError('获取B站用户信息失败', error);
    throw error;
  }
}


function startPeriodicFetch() {
  fetchBilibiliFans();

  const scheduleNextFetch = () => {
    setTimeout(() => {
      fetchBilibiliFans();
      scheduleNextFetch();
    }, apiCallInterval);
  };

  scheduleNextFetch();
  logInfo('开始智能调度获取粉丝数');

  return () => {
    logInfo('停止定期获取粉丝数');
    writeDB().catch(err => logError('最终数据库写入失败', err));
  };
}


app.get('/api/bilibili/userinfo', async (req, res) => {
  try {
    const userId = req.query.mid || process.env.BILIBILI_UID || '647560986';
    const data = await fetchBilibiliUserInfo(userId);
    res.json({
      success: true,
      data: data
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});


app.get('/api/current', (req, res) => {
  res.json({
    success: true,
    data: dbData.current
  });
});


app.get('/api/history', (req, res) => {
  res.json({
    success: true,
    count: dbData.history.length,
    data: dbData.history
  });
});


app.get('/api/status', (req, res) => {
  res.json({
    success: true,
    timestamp: new Date().toISOString(),
    connected_clients: clients.size,
    bilibili_uid: process.env.BILIBILI_UID,
    last_update: dbData.current.timestamp
  });
});


app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});


async function initializeDatabase() {
  await readDB();
  if (!dbData.current) {
    dbData.current = {
      fans: 0,
      timestamp: new Date().toISOString()
    };
  }
  if (!Array.isArray(dbData.history)) {
    dbData.history = [];
  }
  await writeDB();
  logInfo('数据库初始化完成');
}


async function startServer() {
  try {
    logInfo('正在初始化服务器...');
    await initializeDatabase();
    logInfo('数据库初始化完成');
    
    const cleanupFetch = startPeriodicFetch();
    logInfo('数据获取服务已启动');
    
    const PORT = process.env.PORT || 3000;
    const UID = process.env.BILIBILI_UID || '未配置';
    
    app.use((req, res, next) => {
      const start = Date.now();
      res.on('finish', () => {
        const duration = Date.now() - start;
        if (duration > 100) {
          logWarn(`API性能警告: ${req.method} ${req.path} 耗时 ${duration}ms`);
        }
      });
      next();
    });

    server.listen(PORT, () => {
      console.log('\n' + '='.repeat(60));
      logInfo('服务器启动成功！');
      console.log('-'.repeat(60));
      console.log(`  🌐 HTTP服务:     http://localhost:${PORT}`);
      console.log(`  🔌 WebSocket:    ws://localhost:${PORT}`);
      console.log(`  👤 监控用户ID:    ${UID}`);
      console.log(`  📊 当前粉丝数:   ${dbData.current.fans.toLocaleString()}`);
      console.log(`  📝 历史记录数:   ${dbData.history.length}`);
      console.log('-'.repeat(60));
      console.log('  📡 API端点:');
      console.log(`     • GET /api/current       - 获取当前粉丝数`);
      console.log(`     • GET /api/history       - 获取历史粉丝数`);
      console.log(`     • GET /api/status        - 获取服务器状态`);
      console.log(`     • GET /api/bilibili/userinfo - 获取B站用户信息`);
      console.log('-'.repeat(60));
      console.log('  ⚡ 性能优化:');
      console.log(`     ✓ 内存缓存加速`);
      console.log(`     ✓ 异步I/O优化`);
      console.log(`     ✓ 智能API调用间隔`);
      console.log(`     ✓ WebSocket心跳机制`);
      console.log(`     ✓ 批量数据库写入`);
      console.log('='.repeat(60) + '\n');
    });

    const gracefulShutdown = async () => {
      logInfo('收到关闭信号，正在优雅关闭服务器...');
      cleanupFetch();

      try {
        await writeDB();
        logInfo('数据已保存到数据库');
      } catch (err) {
        logError('关闭时数据库写入失败', err);
      }

      const clientCount = clients.size;
      clients.forEach(client => {
        try {
          client.close(1001, '服务器关闭');
        } catch (err) {}
      });
      logInfo(`已关闭 ${clientCount} 个WebSocket连接`);

      server.close(() => {
        logInfo('服务器已成功关闭');
        process.exit(0);
      });

      setTimeout(() => {
        logWarn('优雅关闭超时，强制退出');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', gracefulShutdown);
    process.on('SIGINT', gracefulShutdown);
    process.on('SIGHUP', gracefulShutdown);

  } catch (error) {
    logError('启动服务器失败', error);
    process.exit(1);
  }
}

startServer();

module.exports = { app, server };