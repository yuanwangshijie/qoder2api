import { createRouter, createWebHistory } from 'vue-router'
import { api } from './api'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('./pages/Login.vue'), meta: { public: true, title: '登录' } },
    {
      path: '/',
      component: () => import('./layout/MainLayout.vue'),
      children: [
        { path: '', name: 'dashboard', component: () => import('./pages/Dashboard.vue'), meta: { title: '概览' } },
        { path: 'accounts', name: 'accounts', component: () => import('./pages/Accounts.vue'), meta: { title: '账号' } },
        { path: 'keys', redirect: '/accounts' },
        { path: 'usage', name: 'usage', component: () => import('./pages/Usage.vue'), meta: { title: '请求记录' } },
        { path: 'settings', name: 'settings', component: () => import('./pages/Settings.vue'), meta: { title: '设置' } },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  if (to.meta.public) return true
  try {
    await api('/api/admin/me')
    return true
  } catch {
    return { name: 'login', query: to.fullPath !== '/' ? { redirect: to.fullPath } : {} }
  }
})

router.afterEach((to) => {
  const title = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = title ? `${title} · qoder2api` : 'qoder2api 控制台'
})
