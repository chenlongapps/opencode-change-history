import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { openSessionHistory, type HistoryState } from "./session-history"
import { ChangesDialog } from "./ui/changes"
import { ChangesSidebar } from "./ui/changes-sidebar"

const id = "opencode-change-history"
const openCommand = `${id}.open`
const loading: HistoryState = { status: "loading" }

export default Plugin.define({
  id,
  setup(context) {
    const session = createMemo(() => {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    })
    const [state, setState] = createSignal<{ sessionID: string; value: HistoryState }>()
    let history: { sessionID: string; refresh: () => void } | undefined
    let activeDialog: { sessionID: string; select: (path: string) => void } | undefined
    const dialog = context.ui.dialog
    const stateFor = (sessionID: string) => {
      const current = state()
      return current?.sessionID === sessionID ? current.value : loading
    }

    function open(path?: string) {
      const sessionID = session()
      if (!sessionID) return
      if (activeDialog?.sessionID === sessionID) {
        if (path !== undefined) activeDialog.select(path)
        return
      }
      const [request, setRequest] = createSignal(path === undefined ? undefined : { path })
      const opened = { sessionID, select: (path: string) => setRequest({ path }) }
      activeDialog = opened
      dialog.show(
        () => <ChangesDialog context={context} state={stateFor(sessionID)} request={request()}
          close={() => { if (activeDialog === opened) dialog.clear() }}
          refresh={() => { if (history?.sessionID === sessionID) history.refresh() }} />,
        () => { if (activeDialog === opened) activeDialog = undefined },
      )
      if (activeDialog === opened) dialog.set({ size: "xlarge", centered: true })
    }

    context.ui.slot({
      append: "app",
      render() {
        createEffect(() => {
          const sessionID = session()
          setState(undefined)
          if (!sessionID) return
          const subscription = openSessionHistory(sessionID, context.client, context.data.listen, (value) => {
            setState({ sessionID, value })
          })
          history = { sessionID, refresh: subscription.refresh }
          onCleanup(() => {
            subscription.dispose()
            history = undefined
            if (activeDialog?.sessionID === sessionID) dialog.clear()
          })
        })
        context.keymap.layer(() => ({
          mode: "global",
          commands: [{
            id: openCommand,
            title: "Session change history",
            group: "Session",
            bind: "<leader>h",
            enabled: () => session() !== undefined,
            palette: true,
            slash: { name: "changes" },
            run: () => open(),
          }],
          bindings: [openCommand],
        }))
        return null
      },
    })
    context.ui.slot({
      append: "sidebar.content",
      render: (input) => (
        <Show when={input.sessionID} keyed>
          {(sessionID) => <ChangesSidebar context={context} state={stateFor(sessionID)} open={open} />}
        </Show>
      ),
    })
    return () => { if (activeDialog) dialog.clear() }
  },
})
