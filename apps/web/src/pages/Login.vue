<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import ThemeSwitch from '../components/ThemeSwitch.vue'
import { postJson } from '../api'

const router = useRouter()
const route = useRoute()
const username = ref('admin')
const password = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  if (!password.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await postJson('/api/admin/login', { username: username.value.trim(), password: password.value })
    const redirect = typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/') ? route.query.redirect : '/'
    await router.replace(redirect)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '登录失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <div class="card login-card">
      <div class="row" style="justify-content: space-between">
        <div class="login-brand">
          <span class="brand-mark"><Icon name="zap" :size="19" /></span>
          <h1 class="login-title">qoder2api</h1>
        </div>
        <ThemeSwitch />
      </div>
      <p class="login-sub">自托管 Qoder 多账号网关管理后台</p>
      <form class="form-stack" @submit.prevent="submit">
        <div class="field">
          <label for="username">管理员账号</label>
          <input id="username" v-model="username" type="text" autocomplete="username" placeholder="admin" />
        </div>
        <div class="field">
          <label for="password">密码</label>
          <input id="password" v-model="password" type="password" autocomplete="current-password" placeholder="请输入管理密码" autofocus />
        </div>
        <p v-if="error" class="error-text">{{ error }}</p>
        <button class="btn btn-primary" type="submit" :disabled="busy || !password">
          {{ busy ? '正在登录…' : '登录控制台' }}
        </button>
      </form>
      <p class="hint mt-16">密码由部署环境变量 <code class="mono">ADMIN_PASSWORD</code> 设置；未设置时首次启动会在服务端日志中打印随机密码。</p>
    </div>
  </div>
</template>
