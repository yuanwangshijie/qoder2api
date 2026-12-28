<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { AccountView, ApiKeyView, Realm } from '@qoder2api/shared'
import Icon from './Icon.vue'
import { api, postJson } from '../api'
import { copyText, formatTime } from '../utils'
import { toast } from '../toast'

const props = defineProps<{ account: AccountView }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const keys = ref<ApiKeyView[]>([])
const loading = ref(false)
const error = ref('')
const scope = ref<Realm | 'all'>(props.account.realm)
const creating = ref(false)
const freshKey = ref('')

watch(() => props.account.realm, (realm) => { scope.value = realm })

const visibleKeys = computed(() => keys.value.filter((k) => !k.realm || k.realm === props.account.realm))

async function load() {
  loading.value = true
  error.value = ''
  try {
    keys.value = await api<ApiKeyView[]>('/api/admin/keys')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载 Key 失败'
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function create() {
  if (creating.value) return
  creating.value = true
  freshKey.value = ''
  try {
    const res = await postJson<{ key: string }>('/api/admin/keys', {
      ...(scope.value === 'all' ? {} : { realm: scope.value }),
    })
    freshKey.value = res.key
    toast('API Key 已创建', 'ok')
    await load()
  } catch (err) {
    toast(err instanceof Error ? err.message : '创建失败', 'error')
  } finally {
    creating.value = false
  }
}

async function copyKey(key: string | undefined) {
  if (!key) return
  toast((await copyText(key)) ? 'API Key 已复制' : '复制失败，请手动选择复制', 'info')
}

async function remove(key: ApiKeyView) {
  if (!window.confirm('确定删除该 API Key 吗？使用该 Key 的客户端会立即无法调用。')) return
  try {
    await api(`/api/admin/keys/${key.id}`, { method: 'DELETE' })
    toast('API Key 已删除')
    await load()
  } catch (err) {
    toast(err instanceof Error ? err.message : '删除失败', 'error')
  }
}

function scopeLabel(realm?: Realm): string {
  if (realm === 'cn') return '仅国内版'
  if (realm === 'intl') return '仅国际版'
  return '全部区域'
}
</script>

<template>
  <div class="modal-overlay" @click.self="emit('close')">
    <div class="modal-card key-modal" role="dialog" aria-modal="true" aria-label="管理 API Key">
      <div class="modal-head">
        <div>
          <h2 class="card-title">管理 API Key</h2>
          <p class="hint">{{ props.account.nickname || props.account.uid }} · {{ props.account.realm === 'cn' ? '国内版' : '国际版' }}</p>
        </div>
        <button type="button" class="icon-btn" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="17" /></button>
      </div>
      <div class="modal-body form-stack">
        <form class="form-row" @submit.prevent="create">
          <div class="field">
            <label for="key-manager-scope">使用范围</label>
            <select id="key-manager-scope" v-model="scope">
              <option :value="props.account.realm">{{ props.account.realm === 'cn' ? '仅国内版' : '仅国际版' }}</option>
              <option :value="props.account.realm === 'cn' ? 'intl' : 'cn'">{{ props.account.realm === 'cn' ? '仅国际版' : '仅国内版' }}</option>
              <option value="all">全部区域</option>
            </select>
          </div>
          <div class="form-actions" style="grid-column: 1 / -1">
            <button class="btn btn-primary" type="submit" :disabled="creating"><Icon name="plus" :size="15" />{{ creating ? '创建中…' : '创建 API Key' }}</button>
          </div>
        </form>

        <div v-if="freshKey" class="banner warn" style="display: block">
          <div class="row" style="justify-content: space-between">
            <strong>新 Key 已创建，可直接复制使用：</strong>
            <button class="btn btn-sm btn-ghost" type="button" @click="freshKey = ''"><Icon name="x" :size="13" />关闭提示</button>
          </div>
          <div class="code-block mt-12">
            <code>{{ freshKey }}</code>
            <button class="icon-btn copy-btn" type="button" aria-label="复制新 Key" @click="copyKey(freshKey)"><Icon name="copy" :size="15" /></button>
          </div>
        </div>

        <p v-if="error" class="error-text">{{ error }}</p>
        <div class="table-wrap key-table-wrap">
          <table>
            <thead>
              <tr><th>范围</th><th>API Key</th><th>创建时间</th><th style="text-align: right">操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="k in visibleKeys" :key="k.id">
                <td><span class="badge" :class="k.realm === 'cn' ? 'brand' : k.realm === 'intl' ? 'warn' : ''">{{ scopeLabel(k.realm) }}</span></td>
                <td>
                  <div v-if="k.key" class="key-cell">
                    <code class="key-value">{{ k.key }}</code>
                    <button class="icon-btn" type="button" aria-label="复制 API Key" @click="copyKey(k.key)"><Icon name="copy" :size="14" /></button>
                  </div>
                  <span v-else class="hint">该 Key 仅保存哈希，请重新创建</span>
                </td>
                <td class="nowrap">{{ formatTime(k.createdAt) }}</td>
                <td><div class="row" style="justify-content: flex-end"><button class="btn btn-sm btn-danger" type="button" @click="remove(k)"><Icon name="trash" :size="13" />删除</button></div></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="loading" class="empty">正在加载…</div>
        <div v-else-if="!visibleKeys.length" class="empty">还没有可用的 API Key，在上方创建一个。</div>
        <p class="hint">API Key 明文保存在服务端 <code class="mono">data/keys.json</code>（权限 600），仅登录管理后台后可查看。</p>
      </div>
    </div>
  </div>
</template>
