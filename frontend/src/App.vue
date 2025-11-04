<template>
  <div class="dashboard">
    <!-- 主要内容区域 -->
    <div class="main-content">
      <div class="card">
        <h1 class="title">{{ monitoringTitle }}</h1>
        
        <!-- 粉丝数显示，添加震动动画支持 -->
        <div 
          class="fans-display" 
          ref="fansElement"
          :class="{ 'fan-drop-shake': showFanDropShake }"
        >0</div>
        
        <!-- 粉丝减少警告提示 -->
        
        <!-- 变化指示器 -->
        <transition name="fade">
          <div 
            v-if="changeInfo" 
            class="change-indicator"
            :class="{ 
              'positive': changeInfo.diff > 0,
              'negative': changeInfo.diff < 0
            }"
            :key="`change-${updateCounter}`"
          >
            <span class="change-icon" v-if="changeInfo.diff > 0">📈</span>
            <span class="change-icon" v-else-if="changeInfo.diff < 0">📉</span>
            {{ changeInfo.text }}
            <span class="change-time">{{ changeInfo.time }}</span>
          </div>
        </transition>
        
        <!-- 粉丝减少特殊提示 -->
        <transition name="shake">
          <div 
            v-if="showFanDropAlert" 
            class="fan-drop-alert"
          >
            ⚠️ 粉丝数减少了 {{ Math.abs(dropAmount) }} 个！
          </div>
        </transition>
        
        <!-- 信息文本 -->
        <div class="info-text">
          <span>上次更新: {{ lastUpdateTime }}</span>
          <span class="update-timestamp">({{ formatSecondsCounter(secondsSinceUpdate) }})</span>
        </div>
        <div class="info-text">监控用户: {{ bilibiliUserName }}</div>
        <div class="info-text">用户ID: {{ bilibiliUid }}</div>
        
        <!-- 状态指示器 -->
        <div class="status-indicator">
          <span 
            class="status-dot" 
            :class="{
              'disconnected': wsState === 'disconnected',
              'connecting': wsState === 'connecting'
            }"
          ></span>
          <span>{{ getStatusText() }}</span>
          <span v-if="isSyncing" class="sync-indicator" :class="{ 'sync-active': isSyncing }"></span>
        </div>
      </div>
      
      <!-- 显示图表按钮 -->
      <div v-if="historyData.length > 0 && !showChart" class="chart-toggle-container">
        <button @click="openChartModal" class="chart-toggle-btn">
          <span class="chart-icon">📊</span>
          查看趋势图表
        </button>
      </div>
      
      <!-- 趋势图表弹窗 -->
      <transition name="modal">
        <div v-if="showChart" class="chart-modal-overlay" @click="closeChartModal">
          <div class="chart-modal-container" @click.stop>
            <div class="chart-modal-header">
              <h3>📈 粉丝数变化趋势</h3>
              <button @click="closeChartModal" class="chart-modal-close-btn">
                <span>×</span>
              </button>
            </div>
            <div class="chart-modal-body">
              <div v-if="chartData.length > 0" ref="chartRef" class="chart-full"></div>
              <div v-else class="chart-empty">
                <p>暂无历史数据</p>
              </div>
            </div>
          </div>
        </div>
      </transition>
    </div>
    
    <!-- 页脚 -->
    <div class="footer">
      <p>ASCP-野原新一</p>
      <p>基于 WebSocket 实时更新 | 每10秒自动刷新</p>
      <p class="footer-subtitle">数据存储在本地，最多保留50条记录</p>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { CountUp } from 'countup.js';
import * as echarts from 'echarts';

// 响应式数据
const fansCount = ref(0);
const lastUpdateTime = ref('加载中...');
const lastUpdateTimestamp = ref(0);
const wsState = ref('connecting'); // 'connecting', 'connected', 'disconnected'
const changeInfo = ref(null);
const bilibiliUid = ref(import.meta.env.VITE_BILIBILI_UID || '628418331'); // 从环境变量读取UID，如果没有则使用默认值
const bilibiliUserName = ref('加载中...'); // 新增用户名字段
const monitoringTitle = ref('加载中...粉丝数实时监控'); // 动态标题
const showFanDropAlert = ref(false);
const showFanDropShake = ref(false);
const dropAmount = ref(0);
const isSyncing = ref(false);
const updateCounter = ref(0);
const secondsSinceUpdate = ref(0); // 记录自上次粉丝数更新后的秒数
const apiUpdateInterval = ref(null); // API更新定时器
let dropAlertTimer = null;
let animationFrameId = null;
let relativeTimeUpdateTimer = null;
let secondsTimer = null;

// 引用元素
const fansElement = ref(null);
const chartRef = ref(null);

// 图表相关
const showChart = ref(false);
const chartData = ref([]);
const historyData = ref([]);
let chartInstance = null;
let resizeHandler = null;

// WebSocket和实例
let ws = null;
let countUp = null;
let reconnectTimer = null;

// 格式化时间
function formatTime(timestamp) {
  if (!timestamp) return '--';
  const date = new Date(timestamp);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

// 实时读秒计时器格式化函数
function formatSecondsCounter(seconds) {
  return `${seconds}秒`;
}

// 初始化并启动实时读秒计时器（优化性能）
function setupSecondsCounter() {
  // 清除之前的定时器（如果存在）
  if (secondsTimer) {
    secondsTimer = false; // 停止requestAnimationFrame循环
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId);
    }
  }
  
  // 重置秒数
  secondsSinceUpdate.value = 0;
  
  // 使用requestAnimationFrame优化性能
  let lastUpdate = Date.now();
  
  function updateSeconds() {
    const now = Date.now();
    const elapsed = Math.floor((now - lastUpdate) / 1000);
    
    if (elapsed > 0) {
      secondsSinceUpdate.value += elapsed;
      lastUpdate = now;
    }
    
    if (secondsTimer === true) { // 使用标记而不是ID
      animationFrameId = requestAnimationFrame(updateSeconds);
    }
  }
  
  secondsTimer = true; // 标记定时器正在运行
  animationFrameId = requestAnimationFrame(updateSeconds);
}

// 重置计时器（当粉丝数变化时调用）
function resetSecondsCounter() {
  setupSecondsCounter();
}

// 获取WebSocket状态文本
function getStatusText() {
  switch (wsState.value) {
    case 'connected':
      return '已连接到服务器';
    case 'connecting':
      return '正在连接...';
    case 'disconnected':
      return '连接已断开，正在尝试重连';
    default:
      return '未知状态';
  }
}

// 初始化数字动画
function initCountUp() {
  if (fansElement.value && !countUp) {
    countUp = new CountUp(fansElement.value, fansCount.value, {
      duration: 2.5,
      useEasing: true,
      useGrouping: true,
      separator: ',',
      decimal: '.',
      prefix: '',
      suffix: ''
    });
    if (!countUp.error) {
      countUp.start();
    } else {
      console.error('CountUp初始化错误:', countUp.error);
    }
  }
}

// 触发粉丝减少效果
function triggerFanDropEffects() {
  // 显示震动效果
  showFanDropShake.value = true;
  
  // 3秒后隐藏震动效果
  setTimeout(() => {
    showFanDropShake.value = false;
  }, 1000);
}

// 更新粉丝数显示
function updateFansDisplay(newValue, oldValue) {
  // 标记正在同步
  isSyncing.value = true;
  
  if (countUp) {
    // 增强动画效果：粉丝减少时使用不同的动画参数
    const isDecrease = newValue < oldValue;
    if (isDecrease) {
      // 粉丝减少时使用更快的动画，让用户更容易感知
      countUp.update(newValue, { duration: 1.2 });
    } else {
      // 粉丝增加时使用正常动画
      countUp.update(newValue);
    }
  }
  
  // 增加更新计数器以触发动画
  updateCounter.value++;
  
  // 重置秒数计时器（当粉丝数变化时）
  if (oldValue !== 0 && newValue !== oldValue) {
    resetSecondsCounter();
  }
  
  // 显示变化信息
  if (oldValue !== 0 && newValue !== oldValue) {
    const diff = newValue - oldValue;
    const now = new Date().toLocaleTimeString('zh-CN', { 
      hour: '2-digit', 
      minute: '2-digit', 
      second: '2-digit' 
    });
    
    changeInfo.value = {
      diff: diff,
      text: diff > 0 
        ? `+${diff} 粉丝`
        : `${diff} 粉丝`,
      time: now
    };
    
    // 粉丝减少时显示特殊提示
    if (diff < 0) {
      dropAmount.value = diff;
      showFanDropAlert.value = true;
      triggerFanDropEffects();
      
      // 清除之前的定时器
      if (dropAlertTimer) {
        clearTimeout(dropAlertTimer);
      }
      
      // 5秒后清除特殊提示
      dropAlertTimer = setTimeout(() => {
        showFanDropAlert.value = false;
      }, 5000);
    }
    
    // 3秒后清除变化信息
    setTimeout(() => {
      changeInfo.value = null;
    }, 3000);
  }
  
  // 同步完成后重置状态
  setTimeout(() => {
    isSyncing.value = false;
  }, 500);
}

// 打开图表弹窗
function openChartModal() {
  showChart.value = true;
  if (chartData.value.length > 0) {
    nextTick(() => {
      // 延迟初始化以确保弹窗已渲染
      setTimeout(() => {
        initChart();
      }, 100);
    });
  }
}

// 关闭图表弹窗
function closeChartModal() {
  showChart.value = false;
  // 清理图表实例
  if (chartInstance) {
    chartInstance.dispose();
    chartInstance = null;
  }
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler);
    resizeHandler = null;
  }
}

// 切换图表显示（保留备用）
function toggleChart() {
  if (showChart.value) {
    closeChartModal();
  } else {
    openChartModal();
  }
}

// 初始化图表
function initChart() {
  if (!chartRef.value || chartData.value.length === 0) return;
  
  // 如果已存在实例，先清理
  if (chartInstance) {
    chartInstance.dispose();
    chartInstance = null;
  }
  
  // 创建新实例
  chartInstance = echarts.init(chartRef.value);
  
  // 响应式调整
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler);
  }
  resizeHandler = () => {
    if (chartInstance) {
      chartInstance.resize();
    }
  };
  window.addEventListener('resize', resizeHandler);
  
  const option = {
    backgroundColor: 'transparent',
    // 添加网格配置
    grid: {
      left: '3%',
      right: '4%',
      bottom: '3%',
      top: '15%',
      containLabel: true
    },
    // 工具提示配置
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(0, 0, 0, 0.7)',
      borderColor: 'transparent',
      textStyle: {
        color: '#fff'
      },
      formatter: (params) => {
        const data = params[0];
        const time = new Date(data.value[0]).toLocaleString('zh-CN');
        const value = data.value[1];
        // 格式化粉丝数显示
        let formattedValue = value.toString();
        if (value >= 10000) {
          formattedValue = (value / 10000).toFixed(1) + 'w';
        }
        return `${time}<br/>粉丝数: ${formattedValue}`;
      }
    },
    xAxis: {
      type: 'time',
      boundaryGap: false,
      axisLine: {
        lineStyle: {
          color: '#333'
        }
      },
      axisLabel: {
        color: '#666',
        formatter: (value) => {
          const date = new Date(value);
          return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${date.getMinutes().toString().padStart(2, '0')}`;
        }
      },
      splitLine: {
        show: true,
        lineStyle: {
          color: '#eee',
          type: 'dashed'
        }
      }
    },
    yAxis: {
      type: 'value',
      // 根据当前粉丝数动态计算Y轴范围
      min: () => {
        const currentFans = fansCount.value;
        if (currentFans <= 100) {
          return 3; // 粉丝数较少时，最低价设为3
        } else if (currentFans <= 1000) {
          // 中等粉丝数，设为当前粉丝数的80%
          return Math.floor(currentFans * 0.8);
        } else if (currentFans <= 10000) {
          // 较高粉丝数，设为当前粉丝数的90%
          return Math.floor(currentFans * 0.9);
        } else {
          // 高粉丝数，最低30000或当前粉丝数的95%，取较小值
          return Math.min(30000, Math.floor(currentFans * 0.95));
        }
      },
      max: () => {
        const currentFans = fansCount.value;
        if (currentFans <= 100) {
          return Math.max(50, Math.min(100, currentFans * 10)); // 粉丝数较少时，最高价在50-100之间
        } else if (currentFans <= 1000) {
          // 中等粉丝数，设为当前粉丝数的1.5倍
          return Math.ceil(currentFans * 1.5);
        } else if (currentFans <= 10000) {
          // 较高粉丝数，设为当前粉丝数的1.2倍
          return Math.ceil(currentFans * 1.2);
        } else {
          // 高粉丝数，最高50000或当前粉丝数的1.1倍，取较大值
          return Math.max(50000, Math.ceil(currentFans * 1.1));
        }
      },
      axisLine: {
        show: true,
        lineStyle: {
          color: '#333'
        }
      },
      axisLabel: {
        color: '#666',
        formatter: (value) => {
          if (value >= 10000) {
            return (value / 10000).toFixed(1) + 'w';
          }
          return value.toString();
        }
      },
      splitLine: {
        show: true,
        lineStyle: {
          color: '#eee',
          type: 'dashed'
        }
      }
    },
    series: [
      {
        name: '粉丝数',
        type: 'line',
        data: chartData.value,
        smooth: true, // 平滑曲线
        symbol: 'circle', // 数据点标记
        symbolSize: 4, // 减小数据点大小，避免错位
        lineStyle: {
          width: 3, // 线条宽度
          color: '#1890ff' // 线条颜色
        },
        itemStyle: {
          color: '#1890ff', // 数据点颜色
          borderColor: '#fff', // 数据点边框颜色
          borderWidth: 1 // 减小边框宽度
        },
        emphasis: {
          itemStyle: {
            color: '#1890ff',
            borderColor: '#fff',
            borderWidth: 2,
            shadowBlur: 8,
            shadowColor: 'rgba(24, 144, 255, 0.5)'
          },
          symbolSize: 6 // 鼠标悬停时数据点大小
        },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              {
                offset: 0, color: 'rgba(24, 144, 255, 0.3)'
              },
              {
                offset: 1, color: 'rgba(24, 144, 255, 0.05)'
              }
            ]
          }
        },
        // 添加动画效果
        animationDuration: 1000,
        animationEasing: 'cubicOut'
      }
    ],
    // 添加图例
    legend: {
      data: ['粉丝数'],
      textStyle: {
        color: '#666'
      },
      top: 10
    },
    // 添加标题
    title: {
      text: 'B站粉丝数趋势图',
      textStyle: {
        color: '#333',
        fontSize: 16,
        fontWeight: 'normal'
      },
      left: 'center',
      top: 10
    }
  };
  
  chartInstance.setOption(option, true);
}

// 准备图表数据
function prepareChartData(history) {
  if (!history || history.length === 0) {
    chartData.value = [];
    return;
  }
  
  // 按时间排序（最新的在前）
  const sorted = [...history].reverse();
  chartData.value = sorted.map(item => [item.timestamp, item.fans]);
}

// 前端性能优化配置
const FRONTEND_CONFIG = {
  heartbeatInterval: 30000, // 心跳间隔(ms)，与后端保持一致
  reconnectDelay: 5000,     // 重连延迟(ms)
  maxReconnectAttempts: 5,  // 最大重连次数
  batchUpdateInterval: 1000 // 批量更新间隔(ms)
};

// 连接WebSocket（优化版本）
function connectWebSocket() {
  // 清除之前的重连定时器
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  
  wsState.value = 'connecting';
  
  // 确定WebSocket地址
  // 检查是否在 Electron 环境中
  const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;
  let wsUrl;
  
  if (isElectron) {
    // Electron 环境，直接使用 localhost:3000
    wsUrl = 'ws://localhost:3000';
  } else {
    // Web 环境
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsHost = window.location.hostname;
    const wsPort = process.env.NODE_ENV === 'development' ? 3000 : (window.location.port || '3000');
    wsUrl = `${wsProtocol}//${wsHost}:${wsPort}`;
  }
  
  console.log(`正在连接WebSocket: ${wsUrl}`);
  
  try {
    // 创建WebSocket连接
    ws = new WebSocket(wsUrl);
    
    // 心跳定时器
    let heartbeatTimer = null;
    
    // 连接打开
    ws.onopen = () => {
      console.log('WebSocket连接已建立');
      wsState.value = 'connected';
      isSyncing.value = false;
      reconnectAttempts = 0;
      
      // 启动心跳响应机制
      startHeartbeat(ws, heartbeatTimer);
    };
    
    // 接收消息（优化处理）
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        
        // 处理心跳
        if (data.type === 'ping') {
          // 响应心跳
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong' }));
          }
          return;
        }
        
        // 处理粉丝数更新
        if (data.type === 'fans_update') {
          const oldValue = fansCount.value;
          const newValue = data.fans;
          
          // 优化数据同步：即使值相同也更新时间戳，确保用户知道数据是实时的
          fansCount.value = newValue;
          lastUpdateTime.value = formatTime(data.timestamp);
          lastUpdateTimestamp.value = data.timestamp;
          
          // 更新图表数据
          if (data.timestamp) {
            const newChartPoint = [data.timestamp, newValue];
            chartData.value.push(newChartPoint);
            // 限制图表数据点数量（保留最近50个）
            if (chartData.value.length > 50) {
              chartData.value = chartData.value.slice(-50);
            }
            // 如果图表已显示，更新图表
            if (showChart.value && chartInstance && chartRef.value) {
              nextTick(() => {
                initChart();
              });
            }
          }
          
          // 更新显示
          if (oldValue !== 0 && newValue !== oldValue) {
            updateFansDisplay(newValue, oldValue);
          }
        }
      } catch (error) {
        console.error('解析WebSocket消息失败:', error);
      }
    };
    
    // 连接关闭
    ws.onclose = (event) => {
      console.log(`WebSocket连接已关闭: ${event.code} ${event.reason}`);
      wsState.value = 'disconnected';
      // 清除同步状态
      isSyncing.value = false;
      
      // 清理心跳定时器
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      
      // 尝试重新连接
      scheduleReconnect();
    };
    
    // 连接错误（添加更详细的错误信息）
    ws.onerror = (error) => {
      console.error('WebSocket连接错误:', error);
      wsState.value = 'disconnected';
      isSyncing.value = false;
    };
  } catch (error) {
    console.error('创建WebSocket连接失败:', error);
    wsState.value = 'disconnected';
    // 尝试重连
    scheduleReconnect();
  }
}

// 启动心跳响应机制
function startHeartbeat(ws, heartbeatTimer) {
  // 清理可能存在的定时器
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }
  
  // 心跳响应不需要额外的定时器，只需要响应后端的ping
  console.log('WebSocket心跳响应机制已启动');
}

// 重连尝试次数
let reconnectAttempts = 0;

// 调度重连（智能退避策略）
function scheduleReconnect() {
  if (reconnectAttempts >= FRONTEND_CONFIG.maxReconnectAttempts) {
    console.warn(`已达到最大重连次数(${FRONTEND_CONFIG.maxReconnectAttempts})，停止重连`);
    return;
  }
  
  // 指数退避策略
  const delay = Math.min(FRONTEND_CONFIG.reconnectDelay * Math.pow(2, reconnectAttempts), 30000);
  reconnectAttempts++;
  
  console.log(`将在${delay}ms后进行第${reconnectAttempts}次重连...`);
  
  reconnectTimer = setTimeout(() => {
    console.log(`尝试第${reconnectAttempts}次重连`);
    connectWebSocket();
  }, delay);
}

// 获取 API 基础 URL
function getApiBaseUrl() {
  // 检查是否在 Electron 环境中
  const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;
  
  if (isElectron) {
    // Electron 环境，使用 localhost:3000
    return 'http://localhost:3000';
  } else {
    // Web 环境，使用相对路径或当前域名
    return '';
  }
}

// 获取B站用户信息（使用后端代理解决跨域问题）
async function fetchBilibiliUserInfo() {
  try {
    const apiBaseUrl = getApiBaseUrl();
    const proxyUrl = `${apiBaseUrl}/api/bilibili/userinfo?mid=${bilibiliUid.value}`;
    
    console.log(`正在获取B站用户信息（通过后端代理）: ${proxyUrl}`);
    
    const response = await fetch(proxyUrl);
    const data = await response.json();
    
    if (data.success && data.data && data.data.code === 0 && data.data.data && data.data.data.card) {
      const apiData = data.data;
      const userName = apiData.data.card.name || '未知用户';
      bilibiliUserName.value = userName;
      
      // 更新监控标题
      monitoringTitle.value = `${userName}粉丝数实时监控`;
      console.log(`获取到用户名: ${userName}`);
      
      // 更新粉丝数
      const apiFansCount = apiData.data.card.fans;
      if (apiFansCount !== undefined && apiFansCount !== null) {
        const oldValue = fansCount.value;
        fansCount.value = apiFansCount;
        lastUpdateTime.value = formatTime(new Date());
        
        // 只有在oldValue不为0且与新值不同时才更新显示
        if (oldValue !== 0 && apiFansCount !== oldValue) {
          updateFansDisplay(apiFansCount, oldValue);
        }
      }
      return;
    }
    
    // 如果代理失败，使用备用数据
    console.warn('后端代理请求失败，使用备用数据');
    // 使用备用用户名
    const fallbackName = '杨院长726';
    bilibiliUserName.value = fallbackName;
    monitoringTitle.value = `${fallbackName}粉丝数实时监控`;
    
  } catch (error) {
    console.error('获取B站用户信息失败:', error);
    // 错误情况下使用备用数据
    const fallbackName = '杨院长726';
    bilibiliUserName.value = fallbackName;
    monitoringTitle.value = `${fallbackName}粉丝数实时监控`;
  }
}

// 获取历史数据
async function fetchHistoryData() {
  try {
    const apiBaseUrl = getApiBaseUrl();
    const response = await fetch(`${apiBaseUrl}/api/history`);
    const data = await response.json();
    if (data.success && data.data && data.data.length > 0) {
      // 保存历史数据
      historyData.value = data.data;
      
      // 使用最新的粉丝数初始化
      const latestData = data.data[0];
      fansCount.value = latestData.fans;
      lastUpdateTime.value = formatTime(latestData.timestamp);
      
      // 准备图表数据
      prepareChartData(data.data);
      
      // 初始化数字显示
      nextTick(() => {
        initCountUp();
      });
    }
  } catch (error) {
    console.error('获取历史数据失败:', error);
  }
}

// 监听粉丝数变化
watch(fansCount, (newValue, oldValue) => {
  if (oldValue !== 0 && oldValue !== undefined) {
    updateFansDisplay(newValue, oldValue);
  }
});

// 生命周期钩子
onMounted(async () => {
  // 获取B站用户信息和历史数据
  await Promise.all([
    fetchBilibiliUserInfo(),
    fetchHistoryData()
  ]);
  
  // 连接WebSocket
  connectWebSocket();
  
  // 设置实时读秒计时器
  setupSecondsCounter();
  
  // 设置定期更新机制 - 每60秒更新一次用户信息和粉丝数
  // 这样既保持数据新鲜，又不会过度请求API
  apiUpdateInterval.value = setInterval(() => {
    console.log('定期更新B站用户信息');
    fetchBilibiliUserInfo();
  }, 60000); // 60秒更新一次
});

onUnmounted(() => {
  console.log('组件正在卸载，清理所有资源...');
  
  // 取消所有动画
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
  }
  
  // 优雅关闭WebSocket连接
  if (ws) {
    try {
      ws.close(1000, '组件卸载');
    } catch (err) {
      // 忽略错误
    }
  }
  
  // 清理所有定时器
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }
  
  if (dropAlertTimer) {
    clearTimeout(dropAlertTimer);
  }
  
  if (relativeTimeUpdateTimer) {
    clearInterval(relativeTimeUpdateTimer);
  }
  
  // 停止秒数计时器
  secondsTimer = false;
  
  // 清理API更新定时器
  if (apiUpdateInterval.value) {
    clearInterval(apiUpdateInterval.value);
  }
  
  console.log('资源清理完成');
});

onUnmounted(() => {
  // 取消所有动画
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
  }
  
  // 清理WebSocket连接
  if (ws) {
    ws.close();
  }
  
  // 清理重连定时器
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }
  
  // 清理粉丝减少提示定时器
  if (dropAlertTimer) {
    clearTimeout(dropAlertTimer);
  }
  
  // 清理相对时间更新定时器
  if (relativeTimeUpdateTimer) {
    clearInterval(relativeTimeUpdateTimer);
  }
  
  // 清理秒数计时器
  if (secondsTimer) {
    clearInterval(secondsTimer);
  }
  
  // 清理图表实例
  if (chartInstance) {
    chartInstance.dispose();
    chartInstance = null;
  }
  
  // 清理窗口事件监听
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler);
    resizeHandler = null;
  }
});
</script>
<style scoped>
.dashboard {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 2rem;
  background: linear-gradient(135deg, var(--bg-primary) 0%, var(--bg-secondary) 100%);
}

.main-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 1000px;
  margin: 0 auto;
  flex: 1;
}

.card {
  width: 100%;
  max-width: 600px;
  text-align: center;
  animation: fadeIn 1s ease-in-out;
}

/* 过渡动画 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.fade-enter-from {
  opacity: 0;
  transform: translateY(-10px);
}

.fade-leave-to {
  opacity: 0;
  transform: translateY(10px);
}

/* 粉丝减少震动动画 */
.shake-enter-active {
  animation: shake 0.5s ease-in-out;
}

@keyframes shake {
  0%, 100% {
    transform: translateX(0);
  }
  10%, 30%, 50%, 70%, 90% {
    transform: translateX(-5px);
  }
  20%, 40%, 60%, 80% {
    transform: translateX(5px);
  }
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 响应式调整 */
@media (max-height: 700px) {
  .dashboard {
    padding: 1rem;
  }
  
  .card {
    padding: 1.5rem;
  }
  
  .chart-container {
    height: 220px !important;
    margin-top: 1rem;
  }
}

/* 粉丝减少特殊提示样式 - 毛玻璃效果 */
.fan-drop-alert {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.8rem;
  background: rgba(251, 114, 153, 0.2);
  color: var(--secondary-color, #FB7299);
  border: 1px solid rgba(251, 114, 153, 0.3);
  border-radius: 16px;
  padding: 1.2rem 1.5rem;
  margin: 1rem 0;
  font-size: 1.2rem;
  font-weight: 700;
  text-align: center;
  box-shadow: 0 4px 20px rgba(251, 114, 153, 0.15);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  animation: 
    slideIn 0.5s ease,
    pulse 2s infinite alternate;
  position: relative;
  overflow: hidden;
  transition: all 0.25s ease;
  z-index: 2;
}

.fan-drop-alert:hover {
  background: rgba(251, 114, 153, 0.25);
  transform: translateY(-3px);
  box-shadow: 0 6px 24px rgba(251, 114, 153, 0.25);
  border-color: rgba(251, 114, 153, 0.4);
}

.fan-drop-alert::before {
  content: '';
  position: absolute;
  top: 0;
  left: -100%;
  width: 100%;
  height: 100%;
  background: linear-gradient(90deg, transparent, rgba(255,255,255,0.2), transparent);
  animation: shine 2s infinite;
}

.alert-icon {
  font-size: 1.3rem;
  animation: bounce 0.5s ease-in-out infinite alternate;
}

/* 粉丝减少震动动画 */
@keyframes shake {
  10%, 90% {
    transform: translate3d(-1px, 0, 0);
  }
  20%, 80% {
    transform: translate3d(2px, 0, 0);
  }
  30%, 50%, 70% {
    transform: translate3d(-4px, 0, 0);
  }
  40%, 60% {
    transform: translate3d(4px, 0, 0);
  }
}

.fan-drop-shake {
  animation: fanDropShake 1s ease-in-out;
  color: var(--error-color) !important;
  text-shadow: 0 0 40px rgba(244, 67, 54, 0.5) !important;
}

.sync-indicator {
  display: inline-block;
  width: 8px;
  height: 8px;
  background: var(--accent-color, #00a1d6);
  border-radius: 50%;
  opacity: 0;
  transition: opacity 0.3s ease;
}

.sync-indicator.sync-active {
  opacity: 1;
  animation: pulse 1s infinite;
}

.update-timestamp {
  margin-left: 0.8rem;
  font-size: 0.9rem;
  opacity: 0.8;
}

@keyframes shine {
  100% {
    left: 100%;
  }
}

@keyframes bounce {
  from {
    transform: translateY(0);
  }
  to {
    transform: translateY(-5px);
  }
}

@keyframes pulse {
  from {
    opacity: 1;
    transform: scale(1);
  }
  to {
    opacity: 0.7;
    transform: scale(1.1);
  }
}

@keyframes slideIn {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 变化指示器增强样式 */
.change-indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
}

.change-icon {
  font-size: 1.5rem;
}

.change-time {
  margin-left: 0.5rem;
  font-size: 0.9rem;
  opacity: 0.8;
  font-weight: normal;
}

@-webkit-keyframes pulse-negative {
  0% {
    box-shadow: 0 0 0 0 rgba(251, 114, 153, 0.7);
  }
  70% {
    box-shadow: 0 0 0 10px rgba(251, 114, 153, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(251, 114, 153, 0);
  }
}

@keyframes pulse-negative {
  0% {
    box-shadow: 0 0 0 0 rgba(251, 114, 153, 0.7);
  }
  70% {
    box-shadow: 0 0 0 10px rgba(251, 114, 153, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(251, 114, 153, 0);
  }
}

.change-indicator.negative {
  animation: pulse-negative 1.5s infinite;
}

/* 美化数字显示 */
.fans-display {
  letter-spacing: -1px;
}

/* 增强卡片立体感 */
.card {
  border: 1px solid var(--border-color);
}

@media (max-height: 600px) {
  .footer {
    display: none;
  }
}

/* 图表按钮容器 */
.chart-toggle-container {
  width: 100%;
  max-width: 1000px;
  margin-top: 1.5rem;
  display: flex;
  justify-content: center;
}

.chart-toggle-btn {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.8rem 1.8rem;
  background: var(--accent-color);
  color: white;
  border: none;
  border-radius: 16px;
  font-size: 1rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  box-shadow: 0 4px 12px rgba(0, 161, 214, 0.25);
}

.chart-toggle-btn:hover {
  background: var(--accent-hover);
  transform: translateY(-3px) scale(1.05);
  box-shadow: 0 6px 20px rgba(0, 161, 214, 0.35);
}

.chart-toggle-btn:active {
  transform: translateY(-1px) scale(1.02);
}

.chart-icon {
  font-size: 1.2rem;
  display: inline-block;
  animation: pulse 2s infinite;
}

/* 图表弹窗样式 */
.chart-modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
  padding: 1rem;
  animation: fadeIn 0.3s ease-out;
}

.chart-modal-container {
  width: 100%;
  max-width: 1200px;
  max-height: 90vh;
  background: var(--gradient-card);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-radius: 24px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
  border: var(--glass-border) solid var(--border-color);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: modalSlideUp 0.4s cubic-bezier(0.4, 0, 0.2, 1);
}

.chart-modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1.5rem 2rem;
  border-bottom: 1px solid var(--border-color);
  background: rgba(255, 255, 255, 0.5);
}

.chart-modal-header h3 {
  font-size: 1.5rem;
  font-weight: 700;
  background: var(--gradient-primary);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  margin: 0;
}

.chart-modal-close-btn {
  width: 40px;
  height: 40px;
  border: none;
  background: rgba(0, 0, 0, 0.05);
  border-radius: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.25s ease;
  color: var(--text-primary);
  font-size: 1.8rem;
  line-height: 1;
}

.chart-modal-close-btn:hover {
  background: rgba(239, 68, 68, 0.1);
  color: var(--error-color);
  transform: rotate(90deg) scale(1.1);
}

.chart-modal-close-btn:active {
  transform: rotate(90deg) scale(0.95);
}

.chart-modal-body {
  flex: 1;
  padding: 2rem;
  overflow: auto;
  min-height: 500px;
}

.chart-full {
  width: 100%;
  height: 600px;
  min-height: 500px;
}

.chart-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 400px;
  color: var(--text-secondary);
  font-size: 1.1rem;
}

/* 弹窗动画 */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.3s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-active .chart-modal-container,
.modal-leave-active .chart-modal-container {
  transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
}

.modal-enter-from .chart-modal-container,
.modal-leave-to .chart-modal-container {
  transform: translateY(50px) scale(0.95);
  opacity: 0;
}

@keyframes modalSlideUp {
  from {
    transform: translateY(50px) scale(0.95);
    opacity: 0;
  }
  to {
    transform: translateY(0) scale(1);
    opacity: 1;
  }
}

.footer-subtitle {
  margin-top: 0.5rem;
  font-size: 0.85rem;
  opacity: 0.7;
}

@keyframes fadeInUp {
  from {
    opacity: 0;
    transform: translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 响应式图表弹窗样式 */
@media (max-width: 768px) {
  .chart-modal-container {
    max-width: 100%;
    max-height: 95vh;
    border-radius: 20px;
    margin: 0.5rem;
  }
  
  .chart-modal-header {
    padding: 1rem 1.5rem;
  }
  
  .chart-modal-header h3 {
    font-size: 1.2rem;
  }
  
  .chart-modal-body {
    padding: 1rem;
    min-height: 400px;
  }
  
  .chart-full {
    height: 400px;
    min-height: 350px;
  }
  
  .chart-toggle-btn {
    padding: 0.7rem 1.5rem;
    font-size: 0.9rem;
  }
}

@media (max-width: 480px) {
  .chart-modal-container {
    border-radius: 16px;
    margin: 0;
    max-height: 100vh;
    border-radius: 0;
  }
  
  .chart-modal-header {
    padding: 1rem;
  }
  
  .chart-modal-body {
    padding: 0.8rem;
    min-height: calc(100vh - 120px);
  }
  
  .chart-full {
    height: calc(100vh - 180px);
    min-height: 300px;
  }
}

</style>
