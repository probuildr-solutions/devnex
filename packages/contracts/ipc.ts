// Contract between renderer, main process and database host. All renderer input is validated with these.
import { z } from 'zod'
import type {
  Environment, EnvironmentInput, HttpResponseData, SavedRequest, SavedRequestInput, SendInput, SocketOpenInput, SocketSendInput, StoredCall,
} from './http.ts'
import type {
  ChmodInput, Listing, PathInput, RemoveInput, RenameInput, Server, ServerInput, StartTunnelInput, Tunnel, TunnelInput, ShellAck, ShellData, ShellInput, ShellSize,
} from './ssh.ts'
import type { AiAnswer, AiPrepareApiInput, AiPrepareFollowUpInput, AiPrepareInput, AiPrepareSchemaInput, AiPrepareSocketInput, AiPreview, AiSettings, AiSettingsInput } from './ai.ts'
import type { ExportInput, ImportInput, ScriptInput } from './data.ts'
import type { ColumnInfo, ConnectionStatus, QueryResult, TableInfo } from './driver.ts'

const name = z.string().min(1).max(128)
export const Id = z.uuid()

export const Engine = z.enum(['mysql', 'postgresql'])
export type Engine = z.infer<typeof Engine>

export const ProfileInput = z.strictObject({
  id: Id.optional(),
  name,
  engine: Engine.default('mysql'),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  user: name,
  database: z.string().max(64).default(''),
  tls: z.enum(['disabled', 'preferred', 'required', 'verify']).default('preferred'),
  allowPublicKeyRetrieval: z.boolean().default(false),
  /** An SSH server to connect through. Host and port are then as that server sees them. */
  tunnel: z.uuid().optional(),
  /** Omitted keeps the stored password; an empty string clears it. */
  password: z.string().max(1024).optional(),
})
export type ProfileInput = z.input<typeof ProfileInput>
export type Profile = Omit<z.output<typeof ProfileInput>, 'password' | 'id'> & { id: string }

export const QueryInput = z.strictObject({
  connectionId: Id,
  executionId: Id,
  sql: z.string().min(1).max(4_000_000),
  database: z.string().max(64).optional(),
  maxRows: z.number().int().min(1).max(10_000).default(1000),
})
export type QueryInput = z.input<typeof QueryInput>

export const DatabaseRef = z.strictObject({ connectionId: Id, database: name })
export const TableRef = z.strictObject({ connectionId: Id, database: name, table: name })
export const CancelRef = z.strictObject({ connectionId: Id, executionId: Id })
export const TxInput = z.strictObject({ connectionId: Id, action: z.enum(['begin', 'commit', 'rollback']) })

export interface HistoryEntry {
  at: string
  connectionId: string
  sql: string
  durationMs: number
  error?: string
}

export interface DevNexApi {
  listProfiles(): Promise<Profile[]>
  saveProfile(input: ProfileInput): Promise<Profile>
  deleteProfile(id: string): Promise<void>
  testProfile(input: ProfileInput): Promise<ConnectionStatus>
  connect(id: string): Promise<ConnectionStatus>
  disconnect(id: string): Promise<void>
  databases(connectionId: string): Promise<string[]>
  tables(ref: z.input<typeof DatabaseRef>): Promise<TableInfo[]>
  columns(ref: z.input<typeof TableRef>): Promise<ColumnInfo[]>
  /** Resolves to null when the user declines a destructive statement. */
  query(input: QueryInput): Promise<QueryResult | null>
  cancel(ref: z.input<typeof CancelRef>): Promise<void>
  transaction(input: z.input<typeof TxInput>): Promise<void>
  history(): Promise<HistoryEntry[]>

  /** These resolve to false when the user closes the file dialog or declines. */
  exportData(input: ExportInput): Promise<boolean>
  importData(input: ImportInput): Promise<boolean>
  runSqlFile(input: ScriptInput): Promise<boolean>
  cancelJob(jobId: string): Promise<void>

  getAiSettings(): Promise<AiSettings | null>
  saveAiSettings(input: AiSettingsInput): Promise<AiSettings>
  deleteAiSettings(): Promise<void>
  /** Puts text on the clipboard, whether or not the window has focus. */
  /** Listens on the microphone for these phrases until voiceStop; results arrive as voice events. */
  voiceStart(phrases: string[]): Promise<void>
  voicePhrases(phrases: string[]): Promise<void>
  voiceStop(): Promise<void>
  /** Drives the app's own title bar and menus. */
  windowControl(action: WindowAction): Promise<{ maximized: boolean }>
  copyText(text: string): Promise<void>
  /** Builds a request and returns it for review; nothing is sent until askAi. */
  prepareAi(input: AiPrepareInput): Promise<AiPreview>
  prepareApiAi(input: AiPrepareApiInput): Promise<AiPreview>
  prepareSchemaAi(input: AiPrepareSchemaInput): Promise<AiPreview>
  prepareFollowUpAi(input: AiPrepareFollowUpInput): Promise<AiPreview>
  prepareSocketAi(input: AiPrepareSocketInput): Promise<AiPreview>
  askAi(requestId: string): Promise<AiAnswer>
  cancelAi(requestId: string): Promise<void>

  sendHttp(input: SendInput): Promise<HttpResponseData>
  cancelHttp(executionId: string): Promise<void>
  openSocket(input: SocketOpenInput): Promise<{ protocol: string }>
  sendSocket(input: SocketSendInput): Promise<void>
  closeSocket(sessionId: string): Promise<void>
  listRequests(): Promise<SavedRequest[]>
  saveRequest(input: SavedRequestInput): Promise<SavedRequest>
  /** Asks for a file in the main process; null when the user cancels. */
  importCollection(): Promise<{ imported: number; blanked: number; notes: string[] } | null>
  /** Writes one collection to a file the user picks; null when cancelled. */
  exportCollection(collection: string): Promise<number | null>
  deleteRequest(id: string): Promise<void>
  listEnvironments(): Promise<Environment[]>
  saveEnvironment(input: EnvironmentInput): Promise<Environment>
  deleteEnvironment(id: string): Promise<void>
  /** The calls kept with a saved request, oldest first. */
  requestCalls(requestId: string): Promise<StoredCall[]>
  keepCall(input: { requestId: string; call: StoredCall }): Promise<void>
  dropCall(input: { requestId: string; callId: string }): Promise<void>

  listServers(): Promise<Server[]>
  saveServer(input: ServerInput): Promise<Server>
  deleteServer(id: string): Promise<void>
  forgetHostKey(id: string): Promise<void>
  chooseKeyFile(): Promise<string | null>
  openShell(input: ShellInput): Promise<void>
  sendShell(input: ShellData): Promise<void>
  resizeShell(input: ShellSize): Promise<void>
  ackShell(input: ShellAck): Promise<void>
  closeShell(sessionId: string): Promise<void>
  listDirectory(input: PathInput): Promise<Listing>
  makeDirectory(input: PathInput): Promise<void>
  removeRemote(input: RemoveInput): Promise<void>
  renameRemote(input: RenameInput): Promise<void>
  chmodRemote(input: ChmodInput): Promise<void>
  downloadFile(input: PathInput): Promise<void>
  uploadFiles(input: PathInput): Promise<void>
  cancelTransfer(id: string): Promise<void>
  listTunnels(): Promise<Tunnel[]>
  saveTunnel(input: TunnelInput): Promise<Tunnel>
  deleteTunnel(id: string): Promise<void>
  startTunnel(input: StartTunnelInput): Promise<{ port: number }>
  stopTunnel(runId: string): Promise<void>
}

/** Main to renderer: batches of socket events. */
export const SOCKET_EVENTS = 'devnex:socket-events'

export const SSH_EVENTS = 'devnex:ssh-events'

export const DATA_EVENTS = 'devnex:data-events'

export const WINDOW_ACTIONS = ['state', 'minimize', 'toggleMaximize', 'close', 'fullScreen', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'zoomIn', 'zoomOut', 'zoomReset'] as const
export type WindowAction = (typeof WINDOW_ACTIONS)[number]

export const CHANNELS: (keyof DevNexApi)[] = [
  'windowControl', 'voiceStart', 'voicePhrases', 'voiceStop',
  'listProfiles', 'saveProfile', 'deleteProfile', 'testProfile', 'connect', 'disconnect',
  'databases', 'tables', 'columns', 'query', 'cancel', 'transaction', 'history', 'exportData', 'importData', 'runSqlFile', 'cancelJob',
  'copyText', 'getAiSettings', 'saveAiSettings', 'deleteAiSettings', 'prepareAi', 'prepareApiAi', 'prepareSchemaAi', 'prepareFollowUpAi', 'prepareSocketAi', 'askAi', 'cancelAi',
  'sendHttp', 'cancelHttp', 'openSocket', 'sendSocket', 'closeSocket', 'listRequests', 'saveRequest', 'deleteRequest', 'importCollection', 'exportCollection',
  'listEnvironments', 'saveEnvironment', 'deleteEnvironment', 'requestCalls', 'keepCall', 'dropCall',
  'listServers', 'saveServer', 'deleteServer', 'forgetHostKey', 'chooseKeyFile',
  'openShell', 'sendShell', 'resizeShell', 'ackShell', 'closeShell',
  'listDirectory', 'makeDirectory', 'removeRemote', 'renameRemote', 'chmodRemote',
  'downloadFile', 'uploadFiles', 'cancelTransfer',
  'listTunnels', 'saveTunnel', 'deleteTunnel', 'startTunnel', 'stopTunnel',
]

export type Reply<T> = { ok: true; value: T } | { ok: false; error: { message: string; code: string } }
