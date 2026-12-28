<script setup lang="ts">
import { RouterLink, RouterView, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import ThemeSwitch from '../components/ThemeSwitch.vue'
import ToastHost from '../components/ToastHost.vue'
import { api } from '../api'
import { toast } from '../toast'

const router = useRouter()
const githubUrl = import.meta.env.VITE_GITHUB_URL || 'https://github.com/yuanwangshijie/qoder2api'

const nav = [
  { to: '/', name: '概览', icon: 'dashboard' },
  { to: '/accounts', name: '账号', icon: 'accounts' },
  { to: '/usage', name: '请求记录', icon: 'usage' },
  { to: '/settings', name: '设置', icon: 'settings' },
]

async function logout() {
  try {
    await api('/api/admin/logout', { method: 'POST' })
  } catch {}
  toast('已退出登录')
  await router.replace('/login')
}
</script>

<template>
  <div class="shell">
    <header class="topbar">
      <div class="topbar-inner">
        <RouterLink to="/" class="brand">
          <span class="brand-mark"><Icon name="zap" :size="16" /></span>
          <span class="brand-text">qoder2api</span>
        </RouterLink>
        <nav class="nav" aria-label="主导航">
          <RouterLink v-for="item in nav" :key="item.to" :to="item.to" class="nav-item" :class="{ active: $route.path === item.to }">
            <Icon :name="item.icon" :size="16" />
            <span>{{ item.name }}</span>
          </RouterLink>
        </nav>
        <div class="topbar-actions">
          <ThemeSwitch />
          <a class="icon-btn" :href="githubUrl" target="_blank" rel="noreferrer" title="GitHub 仓库" aria-label="GitHub 仓库"><Icon name="github" :size="17" /></a>
          <button type="button" class="icon-btn" title="退出登录" aria-label="退出登录" @click="logout"><Icon name="logout" :size="17" /></button>
        </div>
      </div>
    </header>
    <main class="page">
      <RouterView />
    </main>
    <ToastHost />
  </div>
</template>
