import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { openSessionHistory, type HistoryState } from "./session-history"
import { ChangesPanel, ChangesSidebar } from "./ui/changes"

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
    const [request, setRequest] = createSignal<{ path?: string }>()
    let history: ReturnType<typeof openSessionHistory> | undefined
    const stateFor = (sessionID: string) => {
      const current = state()
      return current?.sessionID === sessionID ? current.value : loading
    }

    function open(path?: string) {
      setRequest({ path })
      context.ui.panel.open(id)
    }

    context.ui.slot({
      append: "app",
      render() {
        createEffect(() => {
          const sessionID = session()
          setState(undefined)
          setRequest(undefined)
          if (!sessionID) return
          history = openSessionHistory(sessionID, context.client, context.data.listen, (value) => {
            setState({ sessionID, value })
          })
          onCleanup(() => {
            history?.dispose()
            history = undefined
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
        <ChangesSidebar context={context} state={stateFor(input.sessionID)} open={open}
          shortcut={context.keymap.shortcuts(openCommand)[0] ?? "/changes"} />
      ),
    })
    context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === id ? panel.sessionID : undefined} keyed>
          {(sessionID) => (
            <ChangesPanel context={context} panel={panel} state={stateFor(sessionID)}
              request={request()} refresh={() => history?.refresh()} />
          )}
        </Show>
      ),
    })
  },
})
