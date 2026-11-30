export type Report = { text: string }

declare module 'claude-code' {
  interface PluginState {
    'work-report': {
      report: Shaped<Report | null>
      pending: Shaped<boolean>
    }
  }
}
