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
  function chatMenu(e: MouseEvent, chat: Conversation, restored?: () => void) {
    const id = chat.id
    const running = !!useStreams.getState().jobs[id]
    menu(e, 'Действия с чатом', [
      ...chat.archived ? [
        { text: 'Восстановить', icon: ArchiveRestore, run: async () => {
          if (await save({ type: 'archiveChat', id, archived: false })) restored?.()
        } },
      ] : [
        { text: 'Переименовать', icon: Pencil, run: () => open({ kind: 'renameChat', chat }) },
        { text: chat.pinned ? 'Открепить' : 'Закрепить', icon: chat.pinned ? PinOff : Pin,
          run: () => save({ type: 'pinChat', id, pinned: !chat.pinned }) },
        { text: 'Переместить', icon: FolderInput, run: () => open({ kind: 'moveChat', chat }) },
        { text: 'В архив', icon: Archive, disabled: running, run: () => save({ type: 'archiveChat', id, archived: true }) },
      ],
      { text: 'Удалить чат', icon: Trash2, danger: true, separate: true, disabled: running, run: () => open({ kind: 'deleteChat', chat }) },
    ])
  }
  function projectMenu(e: MouseEvent, p: Project, expand?: () => void) {
    const project = p.id
    const jobs = useStreams.getState().jobs
    const running = useWorkspace.getState().data?.chats.some(c => c.project === project && jobs[c.id]) ?? false
    menu(e, 'Действия с проектом', [
      { text: 'Новый чат', icon: SquarePen, run: () => { expand?.(); create(project) } },
      { text: 'Новая папка чатов', icon: FolderPlus, run: () => { expand?.(); open({ kind: 'newGroup', project }) } },
      { text: 'Переименовать', icon: Pencil, separate: true, run: () => open({ kind: 'renameProject', project }) },
      { text: 'Рабочая папка', icon: FolderSync, run: () => open({ kind: 'files', project }) },
      { text: 'Заметка проекта', icon: FileText, run: () => open({ kind: 'note', project }) },
      { text: 'Доступ', icon: ShieldCheck, run: () => open({ kind: 'access', project }) },
      { text: 'Удалить проект', icon: Trash2, danger: true, separate: true, disabled: running, run: () => open({ kind: 'deleteProject', project }) },
    ])
  }
  return { chatMenu, projectMenu }
}
