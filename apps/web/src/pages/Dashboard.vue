<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Overview } from '@qoder2api/shared'
import Icon from '../components/Icon.vue'
import { api } from '../api'
import { copyText, formatNumber } from '../utils'
import { toast } from '../toast'

const overview = ref<Overview | null>(null)
const loading = ref(true)
const error = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    overview.value = await api<Overview>('/api/admin/overview')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载失败'
  } finally {
    loading.value = false
  }
}
onMounted(load)

const baseUrl = computed(() => `${location.origin}/v1`)
const maxDaily = computed(() => Math.max(1, ...(overview.value?.daily.map((d) => d.requests) || [1])))

async function copyBase() {
  toast((await copyText(baseUrl.value)) ? 'Base URL 已复制' : '复制失败，请手动选择复制', 'info')
}
</script>

<template>
  <div class="page-head">
    <div>
      <h1 class="page-title">概览</h1>
      <p class="page-sub">Qoder 账号池与 OpenAI 兼容接口运行状态</p>
    </div>
    <div class="page-actions">
      <button class="btn" type="button" :disabled="loading" @click="load"><Icon name="refresh" :size="15" />{{ loading ? '刷新中' : '刷新' }}</button>
    </div>
  </div>

  <p v-if="error" class="error-text">{{ error }}</p>

  <template v-if="overview">
    <div class="stat-grid">
      <div class="card stat">
        <div class="stat-label"><Icon name="accounts" :size="15" />账号</div>
        <div class="stat-value">{{ overview.accounts.enabled }}<span class="muted" style="font-size: 14px; font-weight: 500"> / {{ overview.accounts.total }}</span></div>
        <div class="stat-hint">国内 {{ overview.accounts.cn }} · 国际 {{ overview.accounts.intl }}</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><Icon name="key" :size="15" />API Key</div>
        <div class="stat-value">{{ overview.keys }}</div>
        <div class="stat-hint">在账号页的「管理 Key」中查看和管理</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><Icon name="zap" :size="15" />可用模型</div>
        <div class="stat-value">{{ overview.models }}</div>
        <div class="stat-hint">按已启用账号的区域统计</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><Icon name="usage" :size="15" />今日请求</div>
        <div class="stat-value">{{ formatNumber(overview.today.requests) }}</div>
        <div class="stat-hint">失败 {{ overview.today.errors }} · 累计 {{ formatNumber(overview.totals.requests) }}</div>
      </div>
    </div>

    <div class="schema-grid mt-16">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">近 7 天请求量</h2>
          <span class="hint">今日 {{ formatNumber(overview.today.requests) }} 次</span>
        </div>
        <div class="card-body">
          <div class="bar-chart">
            <div v-for="d in overview.daily" :key="d.day" class="bar-col">
              <div class="bar-value">{{ d.requests }}</div>
              <div class="bar-track"><div class="bar" :style="{ height: `${Math.max(3, (d.requests / maxDaily) * 100)}%` }"></div></div>
              <div class="bar-label">{{ d.day.slice(5) }}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">今日用量</h2>
          <span class="hint">最近 5000 条记录统计</span>
        </div>
        <div class="card-body">
          <div class="stat-grid" style="grid-template-columns: 1fr 1fr">
            <div>
              <div class="stat-label">提示 Tokens</div>
              <div class="stat-value" style="font-size: 21px">{{ formatNumber(overview.today.promptTokens) }}</div>
            </div>
            <div>
              <div class="stat-label">生成 Tokens</div>
              <div class="stat-value" style="font-size: 21px">{{ formatNumber(overview.today.completionTokens) }}</div>
            </div>
          </div>
          <div class="banner mt-12">
            <Icon name="shield" :size="16" />
            <span>请求记录仅保存模型、Token 用量、耗时与错误摘要，不记录对话内容或密钥。</span>
          </div>
        </div>
      </div>
    </div>

    <div class="card mt-16">
      <div class="card-head">
        <h2 class="card-title">接入地址</h2>
        <span class="badge brand">OpenAI 兼容</span>
      </div>
      <div class="card-body form-stack">
        <div class="code-block">
          <code>{{ baseUrl }}</code>
          <button class="icon-btn copy-btn" type="button" title="复制" aria-label="复制 Base URL" @click="copyBase"><Icon name="copy" :size="15" /></button>
        </div>
        <p class="hint">客户端 Base URL 填上面的地址，API Key 在「API Key」页面创建；模型名填 <code class="mono">/v1/models</code> 返回的 id。</p>
      </div>
    </div>
  </template>
  <div v-else-if="loading" class="empty">正在加载…</div>
</template>
