<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { UsageRow } from '@qoder2api/shared'
import Icon from '../components/Icon.vue'
import { api } from '../api'
import { formatDuration, formatNumber, formatTime } from '../utils'

const rows = ref<UsageRow[]>([])
const loading = ref(true)
const error = ref('')
const limit = ref(200)
const onlyErrors = ref(false)

async function load() {
  loading.value = true
  error.value = ''
  try {
    rows.value = await api<UsageRow[]>(`/api/admin/usage?limit=${limit.value}`)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载失败'
  } finally {
    loading.value = false
  }
}
onMounted(load)

const filteredRows = computed(() => rows.value.filter((r) => !onlyErrors.value || !r.ok))

function protocolLabel(protocol?: string): string {
  if (protocol === 'responses') return 'Responses'
  if (protocol === 'anthropic') return 'Anthropic'
  return 'Chat'
}

function formatTps(r: UsageRow): string {
  const tps = r.tokensPerSecond || (r.completionTokens > 0 && r.ms > 0 ? r.completionTokens / (r.ms / 1000) : 0)
  return tps > 0 ? `${tps.toFixed(1)} tok/s` : '—'
}
</script>

<template>
  <div class="page-head">
    <div>
      <h1 class="page-title">请求记录</h1>
      <p class="page-sub">仅包含用量元数据，不保存提示词、回复正文或账号凭证</p>
    </div>
    <div class="page-actions">
      <select v-model.number="limit" style="width: auto" @change="load">
        <option :value="100">最近 100 条</option>
        <option :value="200">最近 200 条</option>
        <option :value="500">最近 500 条</option>
      </select>
      <button class="btn" type="button" :disabled="loading" @click="load"><Icon name="refresh" :size="15" />刷新</button>
    </div>
  </div>

  <div class="card">
    <div class="card-head">
      <h2 class="card-title">最近请求</h2>
      <label class="row hint" style="cursor: pointer"><input v-model="onlyErrors" type="checkbox" style="width: auto; height: auto" />仅显示失败</label>
    </div>
    <p v-if="error" class="card-body error-text">{{ error }}</p>
    <div v-if="filteredRows.length" class="table-wrap">
      <table class="usage-table">
        <colgroup>
          <col style="width: 9%" />
          <col style="width: 14%" />
          <col style="width: 9%" />
          <col style="width: 6%" />
          <col style="width: 12%" />
          <col style="width: 9%" />
          <col style="width: 8%" />
          <col style="width: 10%" />
          <col style="width: 8%" />
          <col style="width: 15%" />
        </colgroup>
        <thead>
          <tr>
            <th>时间</th>
            <th>模型</th>
            <th>协议</th>
            <th>区域</th>
            <th>Key</th>
            <th class="numeric">提示</th>
            <th class="numeric">生成</th>
            <th class="numeric">Token/s</th>
            <th class="numeric">耗时</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in filteredRows" :key="`${r.ts}-${i}`">
            <td class="nowrap">{{ formatTime(r.ts) }}</td>
            <td class="cell-main">{{ r.model }}</td>
            <td><span class="badge" :class="r.protocol === 'responses' ? 'brand' : r.protocol === 'anthropic' ? 'warn' : ''">{{ protocolLabel(r.protocol) }}</span></td>
            <td><span class="badge">{{ r.realm === 'cn' ? '国内' : '国际' }}</span></td>
            <td>
              <div v-if="r.apiKey" class="mono key-value" :title="r.apiKey">{{ r.apiKey }}</div>
            </td>
            <td class="numeric">{{ formatNumber(r.promptTokens) }}</td>
            <td class="numeric">{{ formatNumber(r.completionTokens) }}</td>
            <td class="numeric nowrap">{{ formatTps(r) }}</td>
            <td class="numeric nowrap">{{ formatDuration(r.ms) }}</td>
            <td>
              <span class="badge" :class="r.ok ? 'ok' : 'err'">{{ r.ok ? '成功' : '失败' }}</span>
              <div v-if="r.error" class="cell-sub status-error" :title="r.error">{{ r.error }}</div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else-if="loading" class="empty">正在加载…</div>
    <div v-else class="empty">{{ rows.length ? '没有符合条件的请求记录' : '还没有请求记录，完成一次模型调用后会显示在这里。' }}</div>
  </div>
</template>
