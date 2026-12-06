<script setup lang="ts">
import { BackIcon, BaseButton, BasePage, Toast, UploadButton } from '@/base'
import { LIB_JS_URL } from '@/core/config/env'
import { useBaseStore } from '@/core/stores/base'
import { useRuntimeStore } from '@/core/stores/runtime'
import { getDefaultWord } from '@/core/types/func'
import type { Dict, Word } from '@/core/types/types'
import { convertToWord, isDictIdMatch, loadJsLib } from '@/core/utils'
import saveAs from 'file-saver'

const route = useRoute()
const router = useRouter()
const baseStore = useBaseStore()
const runtimeStore = useRuntimeStore()

const targetId = computed(() => String(route.query.targetId ?? runtimeStore.editDict?.id ?? ''))
const targetDict = computed<Dict | null>(() => {
  const id = targetId.value
  if (!id) return null
  return baseStore.word.bookList.find(dict => isDictIdMatch(dict, id)) ?? null
})

const fileName = ref('')
const loading = ref(false)
const importLoading = ref(false)
const parsedWords = ref<Word[]>([])
const parsedNotes = ref<Record<string, string>>({})

const previewList = computed(() => parsedWords.value.slice(0, 20))

function extractCell(row: Record<string, any>, keys: string[]) {
  for (const key of keys) {
    const value = row?.[key]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value)
    }
  }
  return ''
}

function normalizeFlatRow(row: Record<string, any>): { word: Word; note?: string } | null {
  const word = extractCell(row, ['单词', 'word', 'Word'])
  if (!word) return null

  const normalized = convertToWord({
    id: '',
    word,
    phonetic0: extractCell(row, ['音标①', 'phonetic0']),
    phonetic1: extractCell(row, ['音标②', 'phonetic1']),
    trans: extractCell(row, ['翻译', 'trans']),
    sentences: extractCell(row, ['例句', 'sentences']),
    phrases: extractCell(row, ['短语', 'phrases']),
    synos: extractCell(row, ['近义词', 'synos']),
    relWords: extractCell(row, ['同根词', 'relWords']),
    etymology: extractCell(row, ['词源', 'etymology']),
  })

  const note = extractCell(row, ['笔记', 'note'])
  return { word: getDefaultWord({ ...normalized, custom: true }), note: note || undefined }
}

function normalizeObjectRow(item: any): { word: Word; note?: string } | null {
  if (!item || typeof item !== 'object') return null
  if (!item.word || !String(item.word).trim()) return null

  const hasStructuredField =
    Array.isArray(item.trans) ||
    Array.isArray(item.sentences) ||
    Array.isArray(item.phrases) ||
    Array.isArray(item.synos) ||
    typeof item.relWords === 'object' ||
    Array.isArray(item.etymology)

  if (hasStructuredField) {
    const word = getDefaultWord({ ...item, id: '', custom: true })
    const note = typeof item.note === 'string' ? item.note.trim() : ''
    return { word, note: note || undefined }
  }

  return normalizeFlatRow(item)
}

function parseRows(rows: any[]): { words: Word[]; notes: Record<string, string> } {
  const words: Word[] = []
  const notes: Record<string, string> = {}

  for (const row of rows) {
    const normalized = normalizeObjectRow(row)
    if (!normalized) continue
    words.push(normalized.word)
    if (normalized.note) {
      notes[normalized.word.word.trim().toLowerCase()] = normalized.note
    }
  }

  return { words, notes }
}

async function parseJsonFile(file: File) {
  const text = await file.text()
  const parsed = JSON.parse(text)
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.words) ? parsed.words : []
  const result = parseRows(rows)
  parsedWords.value = result.words
  parsedNotes.value = result.notes
}

async function parseXlsxFile(file: File) {
  const XLSX = await loadJsLib('XLSX', LIB_JS_URL.XLSX)
  const buffer = await file.arrayBuffer()
  const workbook = XLSX.read(buffer, { type: 'array' })
  const firstSheetName = workbook.SheetNames[0]
  if (!firstSheetName) {
    parsedWords.value = []
    parsedNotes.value = {}
    return
  }

  const worksheet = workbook.Sheets[firstSheetName]
  const rows = XLSX.utils.sheet_to_json(worksheet, { defval: '' }) as Array<Record<string, any>>
  const result = parseRows(rows)
  parsedWords.value = result.words
  parsedNotes.value = result.notes
}

async function onUploadFile(e: any) {
  const file = e?.target?.files?.[0] as File | undefined
  if (!file) return

  fileName.value = file.name
  loading.value = true
  parsedWords.value = []
  parsedNotes.value = {}

  try {
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.json')) {
      await parseJsonFile(file)
    } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
      await parseXlsxFile(file)
    } else {
      Toast.error('仅支持 .xlsx / .xls / .json 文件')
      return
    }

    if (!parsedWords.value.length) {
      Toast.warning('未解析到有效单词，请检查模板格式')
      return
    }

    Toast.success(`解析成功：${parsedWords.value.length} 条`)
  } catch (error: any) {
    console.error(error)
    Toast.error(error?.message || '文件解析失败')
  } finally {
    loading.value = false
  }
}

async function downloadTemplate() {
  const XLSX = await loadJsLib('XLSX', LIB_JS_URL.XLSX)
  const workbook = XLSX.utils.book_new()
  const sampleRows = [
    {
      '单词': 'abandon',
      '音标①': '/əˈbændən/',
      '音标②': '/əˈbændən/',
      '笔记': '示例笔记',
      '翻译': 'v. 放弃',
      '例句': 'He abandoned the plan.\n他放弃了这个计划。',
      '短语': 'abandon oneself to\n沉溺于',
      '近义词': 'v.放弃\ngive up/quit',
      '同根词': '词根:band\n\nn.\nband:带子',
      '词源': 'abandon\nfrom old French',
    },
  ]

  workbook.Sheets['Sheet1'] = XLSX.utils.json_to_sheet(sampleRows)
  workbook.SheetNames = ['Sheet1']

  const arrayBuffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  saveAs(blob, 'word-import-template.xlsx')
}

function backToDict() {
  router.back()
}

function applyImport() {
  if (importLoading.value) return

  const dict = targetDict.value
  if (!dict) {
    Toast.error('未找到目标词典，请返回后重试')
    return
  }

  if (!dict.custom && !dict.system) {
    Toast.warning('官方词典不可直接导入，请先创建副本')
    return
  }

  if (!parsedWords.value.length) {
    Toast.warning('请先选择并解析文件')
    return
  }

  importLoading.value = true
  try {
    const existing = new Set(dict.words.map(item => item.word.trim().toLowerCase()))
    let added = 0
    let skipped = 0

    for (const item of parsedWords.value) {
      const key = item.word.trim().toLowerCase()
      if (!key || existing.has(key)) {
        skipped++
        continue
      }

      const next = getDefaultWord({
        ...item,
        id: dict.words.length + added + 1,
        custom: true,
      })

      dict.words.push(next)
      existing.add(key)
      added++

      const note = parsedNotes.value[key]
      if (note) {
        baseStore.noteData[next.word] = note
      }
    }

    dict.length = dict.words.length

    if (runtimeStore.editDict?.id && isDictIdMatch(runtimeStore.editDict, dict.id)) {
      runtimeStore.editDict.words = dict.words
      runtimeStore.editDict.length = dict.length
    }

    Toast.success(`导入完成：新增 ${added} 条，跳过 ${skipped} 条`)
  } finally {
    importLoading.value = false
  }
}
</script>

<template>
  <BasePage>
    <div class="card import-card">
      <div class="flex justify-between items-center mb-4">
        <BackIcon @click="backToDict" />
        <div class="page-title">批量导入单词</div>
        <div></div>
      </div>

      <div class="mb-3 text-gray-500" v-if="targetDict">
        目标词典：<span class="font-bold color-main">{{ targetDict.name }}</span>
      </div>
      <div class="mb-3 text-red-500" v-else>未找到目标词典，请返回词典详情页后重试。</div>

      <div class="flex gap-2 mb-4 flex-wrap">
        <UploadButton accept=".xlsx,.xls,.json" :disabled="loading" @change="onUploadFile">
          {{ loading ? '解析中...' : '选择文件' }}
        </UploadButton>
        <BaseButton type="info" @click="downloadTemplate">下载 xlsx 模板</BaseButton>
        <BaseButton type="primary" :disabled="!parsedWords.length || !targetDict" :loading="importLoading" @click="applyImport">
          开始导入
        </BaseButton>
      </div>

      <div class="text-gray-500 mb-3" v-if="fileName">当前文件：{{ fileName }}</div>
      <div class="text-gray-500 mb-3">
        支持 `.xlsx/.xls/.json`，xlsx 建议使用模板列：单词、音标①、音标②、笔记、翻译、例句、短语、近义词、同根词、词源。
      </div>

      <div class="line my-3"></div>

      <div class="font-bold mb-2">解析预览（前 20 条）</div>
      <div v-if="previewList.length" class="preview-list">
        <div class="preview-item" v-for="(item, idx) in previewList" :key="item.word + idx">
          <div class="word">{{ idx + 1 }}. {{ item.word }}</div>
          <div class="trans text-gray-500" v-if="item.trans?.length">
            {{ item.trans.map(v => `${v.pos}${v.cn}`).join(' / ') }}
          </div>
        </div>
      </div>
      <div v-else class="text-gray-500">尚未解析到可导入的单词。</div>
    </div>
  </BasePage>
</template>

<style scoped lang="scss">
.import-card {
  max-width: 860px;
  margin: 0 auto;
}

.preview-list {
  max-height: 420px;
  overflow: auto;
  border: 1px solid var(--color-line);
  border-radius: 0.5rem;
}

.preview-item {
  padding: 0.6rem 0.8rem;
  border-bottom: 1px solid var(--color-line);
}

.preview-item:last-child {
  border-bottom: none;
}

.word {
  font-weight: 600;
}
</style>


