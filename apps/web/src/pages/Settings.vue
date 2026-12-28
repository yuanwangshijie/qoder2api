<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Realm } from '@qoder2api/shared'
import Icon from '../components/Icon.vue'
import { api, postJson } from '../api'
import { copyText } from '../utils'
import { toast } from '../toast'

const defaultRealm = ref<Realm>('cn')
const saving = ref(false)
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const changing = ref(false)
const version = ref('')

const baseUrl = computed(() => `${location.origin}/v1`)
const anthropicBaseUrl = computed(() => location.origin)
const repoUrl = import.meta.env.VITE_GITHUB_URL || 'https://github.com/yuanwangshijie/qoder2api'

onMounted(async () => {
  try {
    const [settings, ver] = await Promise.all([
      api<{ defaultRealm: Realm }>('/api/admin/settings'),
      api<{ version: string }>('/api/version'),
    ])
    defaultRealm.value = settings.defaultRealm
    version.value = ver.version
  } catch (err) {
    toast(err instanceof Error ? err.message : '加载设置失败', 'error')
  }
})

async function saveRealm() {
  saving.value = true
  try {
    await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ defaultRealm: defaultRealm.value }) })
    toast('默认区域已保存', 'ok')
  } catch (err) {
    toast(err instanceof Error ? err.message : '保存失败', 'error')
  } finally {
    saving.value = false
  }
}

async function changePassword() {
  if (newPassword.value.length < 10) {
    toast('新密码至少需要 10 位', 'error')
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    toast('两次输入的新密码不一致', 'error')
    return
  }
  changing.value = true
  try {
    await postJson('/api/admin/password', { currentPassword: currentPassword.value, newPassword: newPassword.value })
    toast('密码已修改，请重新登录', 'ok')
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    setTimeout(() => location.assign('/login'), 800)
  } catch (err) {
    toast(err instanceof Error ? err.message : '修改失败', 'error')
  } finally {
    changing.value = false
  }
}

async function copyBase() {
  toast((await copyText(baseUrl.value)) ? 'Base URL 已复制' : '复制失败', 'info')
}

async function copyAnthropicBase() {
  toast((await copyText(anthropicBaseUrl.value)) ? 'Anthropic Base URL 已复制' : '复制失败', 'info')
}
</script>

<template>
  <div class="page-head">
    <div>
      <h1 class="page-title">设置</h1>
      <p class="page-sub">网关默认行为、访问密码与接口信息</p>
    </div>
  </div>

  <div class="schema-grid">
    <div class="card">
      <div class="card-head"><h2 class="card-title">默认区域</h2></div>
      <div class="card-body form-stack">
        <div class="field">
          <label for="default-realm">未指定区域时的首选账号池</label>
          <select id="default-realm" v-model="defaultRealm">
            <option value="cn">国内版</option>
            <option value="intl">国际版</option>
          </select>
        </div>
        <p class="hint">模型名称在两个区域都存在时优先使用默认区域；未检测到可用账号时会尝试另一个区域。</p>
        <div><button class="btn btn-primary" type="button" :disabled="saving" @click="saveRealm">{{ saving ? '保存中…' : '保存' }}</button></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2 class="card-title">修改管理密码</h2></div>
      <div class="card-body">
        <form class="form-stack" @submit.prevent="changePassword">
          <div class="field"><label for="cur-pass">当前密码</label><input id="cur-pass" v-model="currentPassword" type="password" autocomplete="current-password" /></div>
          <div class="field"><label for="new-pass">新密码（至少 10 位）</label><input id="new-pass" v-model="newPassword" type="password" autocomplete="new-password" /></div>
          <div class="field"><label for="confirm-pass">确认新密码</label><input id="confirm-pass" v-model="confirmPassword" type="password" autocomplete="new-password" /></div>
          <div><button class="btn btn-primary" type="submit" :disabled="changing || !currentPassword || !newPassword">{{ changing ? '修改中…' : '修改密码' }}</button></div>
          <p class="hint">修改后会注销当前登录会话，需要使用新密码重新登录。</p>
        </form>
      </div>
    </div>
  </div>

  <div class="card mt-16">
    <div class="card-head">
      <h2 class="card-title">接口与客户端</h2>
      <span class="badge brand">v{{ version || '—' }}</span>
    </div>
    <div class="card-body form-stack">
      <div class="form-row">
        <div class="field">
          <span class="field-label">OpenAI Base URL</span>
          <div class="code-block"><code>{{ baseUrl }}</code><button class="icon-btn copy-btn" type="button" title="复制" @click="copyBase"><Icon name="copy" :size="15" /></button></div>
        </div>
        <div class="field">
          <span class="field-label">Anthropic Base URL</span>
          <div class="code-block"><code>{{ anthropicBaseUrl }}</code><button class="icon-btn copy-btn" type="button" title="复制" @click="copyAnthropicBase"><Icon name="copy" :size="15" /></button></div>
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
      <p class="hint">OpenAI 协议使用 <code class="mono">Authorization: Bearer &lt;API Key&gt;</code>；Anthropic Messages 使用 <code class="mono">x-api-key: &lt;API Key&gt;</code>。完整 Key 可在账号页的「管理 Key」中查看。</p>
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
