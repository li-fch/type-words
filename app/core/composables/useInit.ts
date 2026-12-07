import { APP_VERSION } from '../config/env'
import type { BaseState, SettingState } from '../stores'
import { useBaseStore, useRuntimeStore, useSettingStore } from '../stores'
import { GistSync } from '../utils/gistSync'
import { ensureHashGuardBeforeInit, useDataSyncPersistence } from './useDataSyncPersistence'
import { SyncDataType } from '../types'
import type { SubscriptionCallbackMutation } from 'pinia'
import { onUnmounted } from 'vue'

let unsub = null
let unsub2 = null
let dictSyncTimer: ReturnType<typeof setTimeout> | null = null
let settingSyncTimer: ReturnType<typeof setTimeout> | null = null
let pullSyncTimer: ReturnType<typeof setInterval> | null = null

function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    task,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms)
    }),
  ])
}

export function useInit() {
  const store = useBaseStore()
  const settingStore = useSettingStore()
  const runtimeStore = useRuntimeStore()
  const dataSync = useDataSyncPersistence()
  let initializing = false // 标记是否正在初始化
  let focus = true
  let fetching = false
  let fetching2 = false
  let restoreFetching = false

  const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
    const n = Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.max(min, Math.min(max, Math.floor(n)))
  }
  const getDictPushDebounceMs = () => clampInt(settingStore.dictionaryPushDebounceSeconds, 1, 120, 2) * 1000
  const getDictPullIntervalMs = () => clampInt(settingStore.dictionaryPullIntervalMinutes, 0, 240, 30) * 60 * 1000

  const clearSyncTimers = () => {
    if (dictSyncTimer) clearTimeout(dictSyncTimer)
    if (settingSyncTimer) clearTimeout(settingSyncTimer)
    if (pullSyncTimer) clearInterval(pullSyncTimer)
    dictSyncTimer = null
    settingSyncTimer = null
    pullSyncTimer = null
  }

  const setupPeriodicPull = () => {
    if (pullSyncTimer) clearInterval(pullSyncTimer)
    pullSyncTimer = null
    const intervalMs = getDictPullIntervalMs()
    if (intervalMs <= 0) return
    pullSyncTimer = setInterval(async () => {
      if (!focus || document.hidden || restoreFetching || runtimeStore.globalLoading) return
      try {
        restoreFetching = true
        await dataSync.syncData(
          { [SyncDataType.dict]: null, [SyncDataType.setting]: null },
          { pushWhenLocalNewer: false }
        )
      } finally {
        restoreFetching = false
      }
    }, intervalMs)
  }

  const onvisibilitychange = async () => {
    focus = !document.hidden
    if (focus) {
      try {
        //当激活时，要先获取数据，以保证本地是最新的，以免本地老数据上传到后端覆盖新数据
        if (restoreFetching) return
        restoreFetching = true
        await dataSync.syncData(
          { [SyncDataType.dict]: null, [SyncDataType.setting]: null },
          //只拉不推送
          { pushWhenLocalNewer: false }
        )
      } finally {
        restoreFetching = false
      }
    }
  }

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', onvisibilitychange)
    clearSyncTimers()
    unsub?.()
    unsub2?.()
  })

  //init 有可能重复执行，因为从老网站导了数据之后需要 init
  async function init() {
    if (initializing) return
    initializing = true
    console.time('init')

    //先清理副作用，避免重复监听
    unsub?.()
    unsub2?.()
    clearSyncTimers()
    document.removeEventListener('visibilitychange', onvisibilitychange)

    try {
      try {
        await withTimeout(ensureHashGuardBeforeInit(), 10000, 'ensureHashGuardBeforeInit')
      } catch (error) {
        console.warn('[init] skip hash-guard issue:', error)
      }
      // await userStore.init()
      let dictData = await store.init()
      let settingData = await settingStore.init()

      // Local data should always unblock rendering; remote sync runs best-effort.
      settingStore.load = true
      store.load = true

      if (dictData && settingData) {
        try {
          await withTimeout(
            dataSync.syncData({
              [SyncDataType.dict]: dictData,
              [SyncDataType.setting]: settingData,
            }),
            15000,
            'syncData'
          )
        } catch (error) {
          runtimeStore.isError = true
          console.warn('[init] sync failed, continue with local data:', error)
        }
      }
    } finally {
      console.timeEnd('init')
      initializing = false // 初始化完成，允许保存数据
    }

    //等数据全部准备好，再开启监听，避免循环保存-同步
    document.addEventListener('visibilitychange', onvisibilitychange)
    setupPeriodicPull()
    //用 $subscribe 替代 watch
    unsub = store.$subscribe(async (mutation, data: BaseState) => {
      if (dictSyncTimer) clearTimeout(dictSyncTimer)
      dictSyncTimer = setTimeout(async () => {
        if (fetching || !focus || runtimeStore.globalLoading || restoreFetching) return
        if (data._ignoreWatch) {
          data._ignoreWatch = false
          return
        }
        if (mutation.type === 'direct' && mutation.events?.key === '_ignoreWatch') {
          return
        }
        console.log('store.$subscribe', mutation, data, data._ignoreWatch)
        fetching = true
        try {
          await dataSync.saveDictState(data)
        } finally {
          fetching = false
        }
      }, getDictPushDebounceMs())
    })

    unsub2 = settingStore.$subscribe(async (mutation: SubscriptionCallbackMutation<SettingState>, data: SettingState) => {
      if (settingSyncTimer) clearTimeout(settingSyncTimer)
      settingSyncTimer = setTimeout(async () => {
        if (fetching2 || !focus || runtimeStore.globalLoading || restoreFetching) return
        console.log('settingStore.$subscribe', mutation, data, data._ignoreWatch)
        if (data._ignoreWatch) {
          data._ignoreWatch = false
          return
        }
        if (mutation.type === 'direct' && mutation.events?.key === '_ignoreWatch') {
          return
        }
        fetching2 = true
        try {
          if (mutation.type === 'direct' && mutation.events?.key === 'dictionaryPullIntervalMinutes') setupPeriodicPull()
          await dataSync.saveLocalAndSync(SyncDataType.setting, data)
        } finally {
          fetching2 = false
        }
      }, 1000)
    })

    runtimeStore.isNew = APP_VERSION.version > Number(settingStore.webAppVersion)
    // runtimeStore.isNew = true
    runtimeStore.isError = GistSync.getStatus().status === 'error'
    window.umami?.track('host', { host: window.location.host })
  }

  return init
}
