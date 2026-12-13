import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'
import { applyTheme, readTheme } from './theme'

// 挂载前先套用记住的配色，避免默认色闪一下
applyTheme(readTheme())

createApp(App).mount('#app')