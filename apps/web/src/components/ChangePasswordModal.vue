<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { postJson } from '../api'
import { toast } from '../toast'

const emit = defineEmits<{ (e: 'close'): void }>()

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const changing = ref(false)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !changing.value) emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

async function submit() {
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
    window.setTimeout(() => window.location.assign('/login'), 800)
  } catch (err) {
    toast(err instanceof Error ? err.message : '修改失败', 'error')
  } finally {
    changing.value = false
  }
}
</script>

<template>
  <div class="modal-overlay" @click.self="emit('close')">
    <div class="modal-card password-modal" role="dialog" aria-modal="true" aria-label="修改管理密码">
      <div class="modal-head">
        <div>
          <h2 class="card-title">修改管理密码</h2>
          <p class="hint">修改后当前会话会失效，需要使用新密码重新登录。</p>
        </div>
        <button type="button" class="icon-btn" aria-label="关闭" :disabled="changing" @click="emit('close')"><Icon name="x" :size="17" /></button>
      </div>
      <form class="modal-body form-stack" @submit.prevent="submit">
        <div class="field">
          <label for="cur-pass">当前密码</label>
          <input id="cur-pass" v-model="currentPassword" type="password" autocomplete="current-password" autofocus />
        </div>
        <div class="field">
          <label for="new-pass">新密码（至少 10 位）</label>
          <input id="new-pass" v-model="newPassword" type="password" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="confirm-pass">确认新密码</label>
          <input id="confirm-pass" v-model="confirmPassword" type="password" autocomplete="new-password" />
        </div>
        <div class="row" style="justify-content: flex-end">
          <button class="btn" type="button" :disabled="changing" @click="emit('close')">取消</button>
          <button class="btn btn-primary" type="submit" :disabled="changing || !currentPassword || !newPassword">{{ changing ? '修改中…' : '修改密码' }}</button>
        </div>
      </form>
    </div>
  </div>
</template>
