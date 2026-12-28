<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AccountView, DeviceLoginView, DevicePollView, Realm } from '@qoder2api/shared'
import Icon from '../components/Icon.vue'
import KeyManagerModal from '../components/KeyManagerModal.vue'
import { api, postJson } from '../api'
import { formatNumber, formatTime } from '../utils'
import { toast } from '../toast'

const accounts = ref<AccountView[]>([])
const loading = ref(true)
const error = ref('')
const busyId = ref('')
const keyAccount = ref<AccountView | null>(null)

const login = ref<DeviceLoginView | null>(null)
const pollMessage = ref('')
let pollTimer: number | undefined

const patRealm = ref<Realm>('cn')
const pat = ref('')
const importing = ref(false)

async function load(refresh = false) {
  loading.value = true
  try {
    accounts.value = await api<AccountView[]>(`/api/admin/accounts${refresh ? '?refresh=1' : ''}`)
    error.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载失败'
  } finally {
    loading.value = false
  }
}
onMounted(load)

function stopPoll() {
  if (pollTimer) window.clearTimeout(pollTimer)
  pollTimer = undefined
}
onBeforeUnmount(stopPoll)

async function startLogin(realm: Realm) {
  stopPoll()
  try {
    login.value = await postJson<DeviceLoginView>('/api/admin/accounts/login/start', { realm })
    pollMessage.value = '请在新窗口完成授权，本页面会自动检测结果。'
    const opened = window.open(login.value.authUrl, '_blank', 'noopener,noreferrer')
    if (!opened) pollMessage.value = '浏览器拦截了新窗口，请手动点击上方授权链接。'
    schedulePoll()
  } catch (err) {
    toast(err instanceof Error ? err.message : '发起登录失败', 'error')
  }
}

function schedulePoll() {
  stopPoll()
  if (!login.value) return
  pollTimer = window.setTimeout(() => void pollOnce(), 2500)
}

async function pollOnce() {
  if (!login.value) return
  const state = login.value.state
  try {
    const result = await api<DevicePollView>(`/api/admin/accounts/login/poll?state=${encodeURIComponent(state)}`)
    if (!login.value || login.value.state !== state) return
    pollMessage.value = result.message
    if (result.status === 'ok') {
      toast('账号已添加', 'ok')
      login.value = null
      stopPoll()
      await load()
      return
    }
    if (result.status === 'expired' || result.status === 'error' || result.status === 'unknown') {
      stopPoll()
      return
    }
    schedulePoll()
  } catch (err) {
    pollMessage.value = err instanceof Error ? err.message : '检测失败，稍后重试'
    schedulePoll()
  }
}

async function cancelLogin() {
  stopPoll()
  if (login.value) {
    try {
      await postJson('/api/admin/accounts/login/cancel', { state: login.value.state })
    } catch {}
  }
  login.value = null
  pollMessage.value = ''
}

async function importPat() {
  if (!pat.value.trim() || importing.value) return
  importing.value = true
  try {
    await postJson('/api/admin/accounts/import-pat', { realm: patRealm.value, pat: pat.value.trim() })
    pat.value = ''
    toast('PAT 账号已添加', 'ok')
    await load()
  } catch (err) {
    toast(err instanceof Error ? err.message : '导入失败', 'error')
  } finally {
    importing.value = false
  }
}

async function act(account: AccountView, action: 'toggle' | 'refresh' | 'delete') {
  if (busyId.value) return
  if (action === 'delete' && !window.confirm(`确定删除账号「${account.nickname || account.uid}」吗？其凭证将从服务器移除。`)) return
  busyId.value = account.id
  try {
    if (action === 'toggle') {
      await api(`/api/admin/accounts/${account.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !account.enabled }) })
      toast(account.enabled ? '账号已停用' : '账号已启用')
    } else if (action === 'refresh') {
      const res = await postJson<{ ok: boolean; lastError: string }>(`/api/admin/accounts/${account.id}/refresh`, {})
      toast(res.ok ? '令牌已刷新' : `刷新失败：${res.lastError || '未知错误'}`, res.ok ? 'ok' : 'error')
    } else {
      await api(`/api/admin/accounts/${account.id}`, { method: 'DELETE' })
      toast('账号已删除')
    }
    await load()
  } catch (err) {
    toast(err instanceof Error ? err.message : '操作失败', 'error')
  } finally {
    busyId.value = ''
  }
}

function statusOf(a: AccountView) {
  if (!a.enabled) return { text: '已停用', cls: '' }
  if (a.cooldownUntil > Date.now()) return { text: '冷却中', cls: 'warn' }
  if (a.lastError) return { text: '异常', cls: 'err' }
  if (a.expiresAt && a.expiresAt < Date.now()) return { text: '令牌过期', cls: 'warn' }
  return { text: '可用', cls: 'ok' }
}

function quotaMain(a: AccountView) {
  const q = a.quota
  if (!q) return '—'
  if (q.unlimited) return '不限量'
  return q.total > 0 ? `${formatNumber(q.remain)} / ${formatNumber(q.total)}` : formatNumber(q.remain)
}
</script>

<template>
  <div class="page-head">
    <div>
      <h1 class="page-title">账号</h1>
      <p class="page-sub">国内版与国际版账号相互独立，按模型自动选择区域与可用账号</p>
    </div>
    <div class="page-actions">
      <button class="btn" type="button" :disabled="loading" @click="load(true)"><Icon name="refresh" :size="15" />刷新</button>
      <button class="btn btn-primary" type="button" @click="startLogin('cn')"><Icon name="plus" :size="15" />添加国内账号</button>
      <button class="btn btn-primary" type="button" @click="startLogin('intl')"><Icon name="plus" :size="15" />添加国际账号</button>
    </div>
  </div>

  <div v-if="login" class="card">
    <div class="card-head">
      <h2 class="card-title">{{ login.realm === 'cn' ? '国内版' : '国际版' }}设备授权</h2>
      <button class="btn btn-sm btn-ghost" type="button" @click="cancelLogin"><Icon name="x" :size="14" />取消</button>
    </div>
    <div class="card-body form-stack">
      <p class="hint">在新窗口登录 Qoder 并确认设备授权，完成后本页面会自动添加账号。</p>
      <div class="code-block">
        <code>{{ login.authUrl }}</code>
        <a class="btn btn-sm" :href="login.authUrl" target="_blank" rel="noreferrer">打开授权页<Icon name="external" :size="13" /></a>
      </div>
      <p class="hint">{{ pollMessage }}</p>
    </div>
  </div>

  <div class="card mt-16">
    <div class="card-head"><h2 class="card-title">添加 PAT 账号</h2></div>
    <div class="card-body">
      <form class="form-row" @submit.prevent="importPat">
        <div class="field">
          <label for="pat-realm">区域</label>
          <select id="pat-realm" v-model="patRealm">
            <option value="cn">国内版</option>
            <option value="intl">国际版</option>
          </select>
        </div>
        <div class="field">
          <label for="pat">个人访问令牌</label>
          <input id="pat" v-model="pat" type="password" autocomplete="off" placeholder="pt-…" />
        </div>
        <div class="form-actions" style="grid-column: 1 / -1">
          <button class="btn btn-primary" type="submit" :disabled="importing || !pat.trim()">{{ importing ? '正在导入…' : '导入 PAT' }}</button>
          <span class="hint">令牌只提交给本机服务端保存，接口不会再次返回明文。</span>
        </div>
      </form>
    </div>
  </div>

  <div class="card mt-16">
    <div class="card-head">
      <h2 class="card-title">账号列表</h2>
      <span class="hint">共 {{ accounts.length }} 个</span>
    </div>
    <p v-if="error" class="card-body error-text">{{ error }}</p>
    <div v-if="accounts.length" class="table-wrap accounts-table-wrap">
      <table class="accounts-table">
        <colgroup>
          <col style="width: 230px" />
          <col style="width: 74px" />
          <col style="width: 70px" />
          <col style="width: 82px" />
          <col style="width: 150px" />
          <col style="width: 190px" />
          <col style="width: 104px" />
          <col style="width: 104px" />
          <col style="width: 242px" />
        </colgroup>
        <thead>
          <tr>
            <th>账号</th>
            <th>区域</th>
            <th>来源</th>
            <th>状态</th>
            <th>余额</th>
            <th>用量</th>
            <th>令牌到期</th>
            <th>添加时间</th>
            <th style="text-align: right">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in accounts" :key="a.id">
            <td>
              <div class="cell-main">{{ a.nickname || '未命名账号' }}</div>
              <div class="cell-sub mono account-uid" :title="a.uid">{{ a.uid }}</div>
              <div v-if="a.lastError" class="cell-sub error-text">{{ a.lastError }}</div>
            </td>
            <td><span class="badge" :class="a.realm === 'cn' ? 'brand' : 'warn'">{{ a.realm === 'cn' ? '国内版' : '国际版' }}</span></td>
            <td><span class="badge">{{ a.source === 'oauth' ? 'OAuth' : 'PAT' }}</span></td>
            <td><span class="badge" :class="statusOf(a).cls"><span class="badge-dot"></span>{{ statusOf(a).text }}</span></td>
            <td class="nowrap">
              <template v-if="a.quota">
                <div class="cell-main">{{ quotaMain(a) }}</div>
                <div class="cell-sub">已用 {{ formatNumber(a.quota.used) }}</div>
                <div v-if="a.quotaError" class="cell-sub error-text" :title="a.quotaError">余额更新失败</div>
                <div v-else class="cell-sub">更新于 {{ formatTime(a.quota.updatedAt) }}</div>
              </template>
              <span v-else-if="a.quotaError" class="cell-sub error-text" :title="a.quotaError">查询失败</span>
              <span v-else class="cell-sub">未查询</span>
            </td>
            <td class="nowrap">
              <div class="cell-main">{{ formatNumber(a.usage?.totalTokens || 0) }} tokens</div>
              <div class="cell-sub">{{ formatNumber(a.usage?.requests || 0) }} 次请求</div>
              <div class="cell-sub">{{ formatNumber(a.usage?.promptTokens || 0) }} 输入 / {{ formatNumber(a.usage?.completionTokens || 0) }} 输出</div>
            </td>
            <td class="nowrap">{{ formatTime(a.expiresAt) }}</td>
            <td class="nowrap">{{ formatTime(a.createdAt) }}</td>
            <td>
              <div class="account-actions">
                <button class="btn btn-sm btn-ghost" type="button" :disabled="busyId === a.id" @click="act(a, 'toggle')">{{ a.enabled ? '停用' : '启用' }}</button>
                <button class="btn btn-sm btn-ghost" type="button" :disabled="busyId === a.id" @click="act(a, 'refresh')">刷新令牌</button>
                <button class="btn btn-sm btn-ghost" type="button" @click="keyAccount = a"><Icon name="key" :size="13" />管理 Key</button>
                <button class="btn btn-sm btn-danger" type="button" :disabled="busyId === a.id" title="删除账号" aria-label="删除账号" @click="act(a, 'delete')"><Icon name="trash" :size="13" /></button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="accounts.length" class="account-card-list">
      <article v-for="a in accounts" :key="a.id" class="account-card">
        <div class="account-card-head">
          <div class="grow">
            <div class="account-card-name">{{ a.nickname || '未命名账号' }}</div>
            <div class="cell-sub mono account-uid" :title="a.uid">{{ a.uid }}</div>
          </div>
          <span class="badge" :class="statusOf(a).cls"><span class="badge-dot"></span>{{ statusOf(a).text }}</span>
        </div>
        <div class="account-card-grid">
          <div class="account-card-field">
            <div class="stat-label">余额</div>
            <template v-if="a.quota">
              <div class="cell-main">{{ quotaMain(a) }}</div>
              <div class="cell-sub">已用 {{ formatNumber(a.quota.used) }}</div>
            </template>
            <div v-else-if="a.quotaError" class="cell-sub error-text" :title="a.quotaError">查询失败</div>
            <div v-else class="cell-sub">未查询</div>
          </div>
          <div class="account-card-field">
            <div class="stat-label">用量</div>
            <div class="cell-main">{{ formatNumber(a.usage?.totalTokens || 0) }} tokens</div>
            <div class="cell-sub">{{ formatNumber(a.usage?.requests || 0) }} 次请求</div>
          </div>
          <div class="account-card-field">
            <div class="stat-label">区域 / 来源</div>
            <div class="row mt-6">
              <span class="badge" :class="a.realm === 'cn' ? 'brand' : 'warn'">{{ a.realm === 'cn' ? '国内版' : '国际版' }}</span>
              <span class="badge">{{ a.source === 'oauth' ? 'OAuth' : 'PAT' }}</span>
            </div>
          </div>
          <div class="account-card-field">
            <div class="stat-label">令牌到期</div>
            <div class="cell-main">{{ formatTime(a.expiresAt) }}</div>
          </div>
        </div>
        <p v-if="a.lastError" class="cell-sub error-text mt-12">{{ a.lastError }}</p>
        <div class="account-card-foot">
          <span class="hint">添加于 {{ formatTime(a.createdAt) }}</span>
          <div class="row" style="justify-content: flex-end">
            <button class="btn btn-sm" type="button" :disabled="busyId === a.id" @click="act(a, 'toggle')">{{ a.enabled ? '停用' : '启用' }}</button>
            <button class="btn btn-sm" type="button" :disabled="busyId === a.id" @click="act(a, 'refresh')">刷新令牌</button>
            <button class="btn btn-sm" type="button" @click="keyAccount = a"><Icon name="key" :size="13" />管理 Key</button>
            <button class="btn btn-sm btn-danger" type="button" :disabled="busyId === a.id" title="删除账号" aria-label="删除账号" @click="act(a, 'delete')"><Icon name="trash" :size="13" /></button>
          </div>
        </div>
      </article>
    </div>
    <div v-else-if="loading" class="empty">正在加载…</div>
    <div v-else class="empty">还没有账号，点击右上角添加 Qoder 账号。</div>
  </div>

  <KeyManagerModal v-if="keyAccount" :account="keyAccount" @close="keyAccount = null" />
</template>
