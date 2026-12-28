<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import { currentThemeMode, setThemeMode, type ThemeMode } from '../theme'

const mode = ref<ThemeMode>(currentThemeMode())
const options: Array<{ value: ThemeMode; icon: string; label: string }> = [
  { value: 'system', icon: 'monitor', label: '跟随系统' },
  { value: 'light', icon: 'sun', label: '日间模式' },
  { value: 'dark', icon: 'moon', label: '夜间模式' },
]
function pick(value: ThemeMode) {
  mode.value = value
  setThemeMode(value)
}
</script>

<template>
  <div class="theme-switch" role="group" aria-label="主题">
    <button
      v-for="opt in options"
      :key="opt.value"
      type="button"
      :class="{ active: mode === opt.value }"
      :title="opt.label"
      :aria-label="opt.label"
      @click="pick(opt.value)"
    >
      <Icon :name="opt.icon" :size="15" />
    </button>
  </div>
</template>
