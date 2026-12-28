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
const anthropicBaseUrl = computed(() => location.origin)
const repoUrl = import.meta.env.VITE_GITHUB_URL || 'https://github.com/yuanwangshijie/qoder2api'
const maxDaily = computed(() => Math.max(1, ...(overview.value?.daily.map((d) => d.requests) || [1])))

async function copyBase() {
  toast((await copyText(baseUrl.value)) ? 'Base URL 已复制' : '复制失败，请手动选择复制', 'info')
}

async function copyAnthropicBase() {
  toast((await copyText(anthropicBaseUrl.value)) ? 'Anthropic Base URL 已复制' : '复制失败，请手动选择复制', 'info')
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
        <h2 class="card-title">接口与客户端</h2>
        <span class="badge brand">v{{ overview.version }}</span>
      </div>
      <div class="card-body form-stack">
        <div class="form-row">
          <div class="field">
            <span class="field-label">OpenAI Base URL</span>
            <div class="code-block"><code>{{ baseUrl }}</code><button class="icon-btn copy-btn" type="button" title="复制" aria-label="复制 OpenAI Base URL" @click="copyBase"><Icon name="copy" :size="15" /></button></div>
          </div>
          <div class="field">
            <span class="field-label">Anthropic Base URL</span>
            <div class="code-block"><code>{{ anthropicBaseUrl }}</code><button class="icon-btn copy-btn" type="button" title="复制" aria-label="复制 Anthropic Base URL" @click="copyAnthropicBase"><Icon name="copy" :size="15" /></button></div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>接口</th><th>协议</th><th>说明</th><th>鉴权</th></tr></thead>
            <tbody>
              <tr><td class="mono">GET /v1/models</td><td><span class="badge">OpenAI</span></td><td>列出当前账号区域可用模型</td><td class="mono">Authorization: Bearer</td></tr>
              <tr><td class="mono">POST /v1/chat/completions</td><td><span class="badge">OpenAI</span></td><td>Chat Completions，支持流式与非流式</td><td class="mono">Authorization: Bearer</td></tr>
              <tr><td class="mono">POST /v1/responses</td><td><span class="badge brand">Responses</span></td><td>OpenAI Responses API，支持流式与非流式</td><td class="mono">Authorization: Bearer</td></tr>
              <tr><td class="mono">POST /v1/messages</td><td><span class="badge warn">Anthropic</span></td><td>Anthropic Messages，支持流式与非流式</td><td class="mono">x-api-key</td></tr>
            </tbody>
          </table>
        </div>
        <p class="hint">OpenAI 协议使用 <code class="mono">Authorization: Bearer &lt;API Key&gt;</code>；Anthropic Messages 使用 <code class="mono">x-api-key: &lt;API Key&gt;</code>。API Key 可在账号页的「管理 Key」中创建和查看。</p>
      </div>
    </div>

    <div class="card mt-16">
      <div class="card-head"><h2 class="card-title">数据与隐私</h2></div>
      <div class="card-body form-stack">
        <p class="hint">账号凭证、API Key 与用量记录保存在服务端数据目录（容器内为 <code class="mono">/app/data</code>），建议在 compose 中挂载持久卷。API Key 仅登录管理后台后可查看。</p>
        <p class="hint">网关不记录对话正文与账号令牌；令牌只在服务端用于上游请求。请勿把管理端口直接暴露到公网，公网访问应经过 HTTPS 反向代理。</p>
        <div class="row">
          <a class="btn btn-sm" :href="repoUrl" target="_blank" rel="noreferrer"><Icon name="github" :size="14" />GitHub 仓库</a>
        </div>
      </div>
    </div>
  </template>
  <div v-else-if="loading" class="empty">正在加载…</div>
</template>
