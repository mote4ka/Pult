import { teamPending, useTeams } from '../state/team'
import { tr } from '../i18n'
import type { MouseEvent } from 'react'
import { Archive, ArchiveRestore, FileText, FolderInput, FolderPlus, FolderSync, Pencil, Pin, PinOff, ShieldCheck, SquarePen, Trash2 } from 'lucide-react'
import type { Conversation, Project } from '../ipc/workspace'
import { useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'
import { useMenu } from './ContextMenu'
import type { Dialog } from './Dialogs'

export function useWorkspaceMenus(open: (dialog: Dialog) => void, create: (id: string, group?: string) => void) {
  const menu = useMenu()
  const save = useWorkspace(s => s.save)
  function chatMenu(e: MouseEvent, chat: Conversation, restored?: () => void, tabActions: Parameters<typeof menu>[2] = []) {
    const id = chat.id
    const running = !!useStreams.getState().jobs[id] || teamPending(useTeams.getState().jobs[id])
    menu(e, tr("Chat actions"), [
      ...tabActions,
      ...chat.archived ? [
        { text: tr("Restore"), icon: ArchiveRestore, run: async () => {
          if (await save({ type: 'archiveChat', id, archived: false })) restored?.()
        } },
      ] : [
        { text: tr("Rename"), icon: Pencil, separate: !!tabActions.length, run: () => open({ kind: 'renameChat', chat }) },
        { text: chat.pinned ? tr("Unpin") : tr("Pin"), icon: chat.pinned ? PinOff : Pin,
          run: () => save({ type: 'pinChat', id, pinned: !chat.pinned }) },
        { text: tr("Move"), icon: FolderInput, run: () => open({ kind: 'moveChat', chat }) },
        { text: tr("Archive chat"), icon: Archive, disabled: running, run: () => save({ type: 'archiveChat', id, archived: true }) },
      ],
      { text: tr("Delete chat"), icon: Trash2, danger: true, separate: true, disabled: running, run: () => open({ kind: 'deleteChat', chat }) },
    ])
  }
  function projectMenu(e: MouseEvent, p: Project, expand?: () => void) {
    const project = p.id
    const jobs = useStreams.getState().jobs
    const teams = useTeams.getState().jobs
    const running = useWorkspace.getState().data?.chats.some(c => c.project === project && (jobs[c.id] || teamPending(teams[c.id]))) ?? false
    menu(e, tr("Project actions"), [
      { text: tr("New chat"), icon: SquarePen, run: () => { expand?.(); create(project) } },
      { text: tr("New chat folder"), icon: FolderPlus, run: () => { expand?.(); open({ kind: 'newGroup', project }) } },
      { text: tr("Rename"), icon: Pencil, separate: true, run: () => open({ kind: 'renameProject', project }) },
      { text: tr("Working folder"), icon: FolderSync, run: () => open({ kind: 'files', project }) },
      { text: tr("Project note"), icon: FileText, run: () => open({ kind: 'note', project }) },
      { text: tr("Access"), icon: ShieldCheck, run: () => open({ kind: 'access', project }) },
      { text: tr("Delete project"), icon: Trash2, danger: true, separate: true, disabled: running, run: () => open({ kind: 'deleteProject', project }) },
    ])
  }
  return { chatMenu, projectMenu }
}
