import { reactive } from 'vue'

export interface ToastItem {
  id: number
  message: string
  type: 'ok' | 'error' | 'info'
}

export const toasts = reactive<ToastItem[]>([])
let seq = 0

export function toast(message: string, type: ToastItem['type'] = 'info'): void {
  const id = ++seq
  toasts.push({ id, message, type })
  setTimeout(() => {
    const index = toasts.findIndex((t) => t.id === id)
    if (index >= 0) toasts.splice(index, 1)
  }, 3500)
}
