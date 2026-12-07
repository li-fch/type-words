import { useRuntimeStore } from '../stores'

export const GIST_SYNC_CONFIG_KEY = 'gist_sync_config'
export const GIST_SYNC_FILE = 'typewords_data.json'

export type GistSyncStatus = 'idle' | 'syncing' | 'success' | 'error'

export interface GistSyncConfig {
  token: string
  gistId: string
  status: GistSyncStatus
  statusMessage?: string
}

type RemoteRow = {
  type: string
  data: any
  data_version?: number
  updated_at?: string
}

const defaultConfig: GistSyncConfig = {
  token: '',
  gistId: '',
  status: 'idle',
}

function parseConfig(raw: string | null): GistSyncConfig | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<GistSyncConfig>
    if (!parsed?.token || !parsed?.gistId) return null
    return {
      token: parsed.token,
      gistId: parsed.gistId,
      status: parsed.status ?? 'idle',
      statusMessage: parsed.statusMessage,
    }
  } catch {
    return null
  }
}

function parseRows(content: string): Record<string, RemoteRow> {
  if (!content) return {}
  try {
    const parsed = JSON.parse(content)
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as Record<string, RemoteRow>
  } catch {
    return {}
  }
}

class GistQueryBuilder implements PromiseLike<{ data: any; error: any }> {
  private selectedColumns: string[] | null = null
  private includedTypes: string[] | null = null
  private requireVersionNotNull = false

  constructor(private client: GistApiClient) {}

  select(columns: string) {
    this.selectedColumns = columns
      .split(',')
      .map(col => col.trim())
      .filter(Boolean)
    return this
  }

  in(field: string, values: string[]) {
    if (field === 'type') {
      this.includedTypes = values
    }
    return this
  }

  not(field: string, operator: string, value: any) {
    if (field === 'data_version' && operator === 'is' && value === null) {
      this.requireVersionNotNull = true
    }
    return this
  }

  async upsert(rows: RemoteRow[]) {
    return this.client.upsertRows(rows)
  }

  async insert(row: RemoteRow) {
    return this.client.insertRow(row)
  }

  then<TResult1 = { data: any; error: any }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled ?? undefined, onrejected ?? undefined)
  }

  private async execute() {
    const rowsResult = await this.client.readRows()
    if (rowsResult.error) return rowsResult

    let rows = rowsResult.data
    if (this.includedTypes?.length) {
      const includeSet = new Set(this.includedTypes)
      rows = rows.filter(row => includeSet.has(row.type))
    }
    if (this.requireVersionNotNull) {
      rows = rows.filter(row => row.data_version != null)
    }

    if (this.selectedColumns?.length) {
      rows = rows.map(row => {
        const picked: Record<string, any> = {}
        this.selectedColumns!.forEach(column => {
          picked[column] = (row as any)[column]
        })
        return picked
      })
    }

    return { data: rows, error: null }
  }
}

class GistApiClient {
  constructor(private token: string, private gistId: string) {}

  from(table: string) {
    if (table !== 'typewords_data') {
      throw new Error(`Unsupported table: ${table}`)
    }
    return new GistQueryBuilder(this)
  }

  async upsertRows(rows: RemoteRow[]) {
    const current = await this.readRowsMap()
    if (current.error) return current

    rows.forEach(row => {
      current.data[row.type] = row
    })

    return await this.writeRowsMap(current.data)
  }

  async insertRow(row: RemoteRow) {
    const current = await this.readRowsMap()
    if (current.error) return current

    if (!current.data[row.type]) {
      current.data[row.type] = row
    }

    return await this.writeRowsMap(current.data)
  }

  async readRows() {
    const result = await this.readRowsMap()
    if (result.error) return { data: [], error: result.error }
    return { data: Object.values(result.data), error: null }
  }

  private async readRowsMap() {
    try {
      const response = await fetch(`https://api.github.com/gists/${this.gistId}`, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
        },
      })
      if (!response.ok) {
        const text = await response.text()
        return { data: {}, error: { message: `Gist read failed: ${response.status} ${text}` } }
      }

      const payload = await response.json()
      const file = payload?.files?.[GIST_SYNC_FILE]
      if (!file?.content) {
        return { data: {}, error: null }
      }

      return { data: parseRows(file.content), error: null }
    } catch (error: any) {
      return { data: {}, error: { message: error?.message ?? String(error) } }
    }
  }

  private async writeRowsMap(rowsMap: Record<string, RemoteRow>) {
    try {
      const response = await fetch(`https://api.github.com/gists/${this.gistId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          files: {
            [GIST_SYNC_FILE]: {
              content: JSON.stringify(rowsMap, null, 2),
            },
          },
        }),
      })

      if (!response.ok) {
        const text = await response.text()
        return { data: null, error: { message: `Gist write failed: ${response.status} ${text}` } }
      }

      return { data: null, error: null }
    } catch (error: any) {
      return { data: null, error: { message: error?.message ?? String(error) } }
    }
  }
}

export class GistSync {
  static instance: GistApiClient | null = null
  static token = ''
  static gistId = ''
  static errorCount = 0

  static getConfig(): GistSyncConfig | null {
    return parseConfig(localStorage.getItem(GIST_SYNC_CONFIG_KEY))
  }

  static setConfig(partial: Partial<GistSyncConfig>) {
    const current = this.getConfig() ?? defaultConfig
    const next: GistSyncConfig = {
      token: partial.token ?? current.token,
      gistId: partial.gistId ?? current.gistId,
      status: partial.status ?? current.status,
      statusMessage: partial.statusMessage !== undefined ? partial.statusMessage : current.statusMessage,
    }
    localStorage.setItem(GIST_SYNC_CONFIG_KEY, JSON.stringify(next))
  }

  static saveConfig(token: string, gistId: string) {
    this.instance = null
    this.setConfig({ token, gistId })
  }

  static removeConfig() {
    this.instance = null
    localStorage.removeItem(GIST_SYNC_CONFIG_KEY)
  }

  static check(): boolean {
    const c = this.getConfig()
    if (!c?.token || !c?.gistId) return false
    if (c.status !== 'success') return false
    this.token = c.token
    this.gistId = c.gistId
    return true
  }

  static getInstance(): GistApiClient {
    if (!this.instance) {
      const c = this.getConfig()
      if (!c?.token || !c?.gistId) {
        throw new Error('Missing GitHub token or Gist ID')
      }
      this.token = c.token
      this.gistId = c.gistId
      this.instance = new GistApiClient(this.token, this.gistId)
    }
    return this.instance
  }

  static getStatus(): { status: GistSyncStatus; statusMessage?: string } {
    const c = this.getConfig()
    return {
      status: c?.status ?? 'idle',
      statusMessage: c?.statusMessage,
    }
  }

  static setStatus(status: GistSyncStatus, statusMessage?: string) {
    if (status === 'error') {
      if ('TypeError: Failed to fetch' === statusMessage && this.errorCount < 3) {
        this.errorCount++
        return
      }
      window?.umami?.track('gist-error', { error: statusMessage })
    }
    if (status !== 'error') {
      this.errorCount = 0
    }
    const runtimeStore = useRuntimeStore()
    runtimeStore.isError = status === 'error'
    this.setConfig({ status, statusMessage })
  }
}

