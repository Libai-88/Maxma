import { canvasBackupStores } from '@/components/workbench/design/designCanvasStorage'
import { deckBackupStore } from '@/lib/deckStorage'
import { libraryBackupStore } from '@/lib/assetStorage'
import { templateBackupStore } from '@/lib/deckTemplateStore'

const preferences = new Set([
  'maxma.theme', 'maxma.frontend', 'maxma.density', 'maxma.material', 'maxma.typography',
  'maxma.cowork.notify', 'maxma_session_id', 'maxmahere.workbench-ui.v2', 'maxma.kanna_sidebar_collapsed',
])
const prefixes = ['maxma.deck.active.', 'maxma.deck.owner.', 'maxma.deck.fallback.', 'maxma.deck.template.', 'maxmahere.design-canvas.v1:']
const included = (key: string) => preferences.has(key) || prefixes.some((prefix) => key.startsWith(prefix))
type Entry = [string, unknown]
type Snapshot = { format: 1; preferences: Record<string, string>; stores: {
  projects: Entry[]; assets: Entry[]; decks: Entry[]; library: Entry[]; templates: Entry[]
} }

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function entries(transaction: IDBTransaction, name: string): Promise<Entry[]> {
  const store = transaction.objectStore(name)
  const [keys, values] = await Promise.all([result(store.getAllKeys()), result(store.getAll())])
  return keys.flatMap((key, index) => typeof key === 'string' ? [[key, values[index]]] : [])
}

async function databases() {
  const [canvas, decks, library, templates] = await Promise.all([
    canvasBackupStores.open(), deckBackupStore.open(), libraryBackupStore.open(), templateBackupStore.open(),
  ])
  if (!canvas || !library) throw new Error('本地文档存储无法读取')
  return { canvas, decks, library, templates }
}

export async function capturePortableBrowserState(): Promise<string> {
  const { canvas, decks, library, templates } = await databases()
  const canvasRead = canvas.transaction([canvasBackupStores.projects, canvasBackupStores.assets], 'readonly')
  const [projects, assets, documents, materials, packs] = await Promise.all([
    entries(canvasRead, canvasBackupStores.projects), entries(canvasRead, canvasBackupStores.assets),
    entries(decks.transaction(deckBackupStore.name, 'readonly'), deckBackupStore.name),
    entries(library.transaction(libraryBackupStore.name, 'readonly'), libraryBackupStore.name),
    entries(templates.transaction(templateBackupStore.name, 'readonly'), templateBackupStore.name),
  ])
  const saved: Record<string, string> = Object.create(null)
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key || !included(key)) continue
    const value = localStorage.getItem(key)
    if (value !== null) saved[key] = value
  }
  return JSON.stringify({ format: 1, preferences: saved, stores: {
    projects, assets, decks: documents, library: materials, templates: packs,
  } } satisfies Snapshot)
}

function validateEntries(value: unknown): value is Entry[] {
  return Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string')
}

function replaceStores(database: IDBDatabase, stores: Record<string, Entry[]>): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(Object.keys(stores), 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('无法恢复本地文档'))
    try {
      for (const [name, rows] of Object.entries(stores)) {
        const store = transaction.objectStore(name)
        store.clear()
        for (const [key, value] of rows) {
          if (store.keyPath === null) store.put(value, key)
          else store.put(value)
        }
      }
    } catch (error) {
      transaction.abort()
      reject(error)
    }
  })
}

export async function restorePortableBrowserState(state: string): Promise<void> {
  const saved = JSON.parse(state) as Partial<Snapshot>
  if (saved?.format !== 1 || !saved.preferences || typeof saved.preferences !== 'object' || !saved.stores ||
      !validateEntries(saved.stores.projects) || !validateEntries(saved.stores.assets) || !validateEntries(saved.stores.decks) ||
      !validateEntries(saved.stores.library) || !validateEntries(saved.stores.templates) ||
      Object.values(saved.preferences).some((value) => typeof value !== 'string')) {
    throw new Error('备份界面数据格式有误')
  }
  const { canvas, decks, library, templates } = await databases()
  await replaceStores(canvas, { [canvasBackupStores.projects]: saved.stores.projects, [canvasBackupStores.assets]: saved.stores.assets })
  await replaceStores(decks, { [deckBackupStore.name]: saved.stores.decks })
  await replaceStores(library, { [libraryBackupStore.name]: saved.stores.library })
  await replaceStores(templates, { [templateBackupStore.name]: saved.stores.templates })
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
  for (const key of keys) if (key && included(key)) localStorage.removeItem(key)
  for (const [key, value] of Object.entries(saved.preferences)) if (included(key)) localStorage.setItem(key, value)
}
