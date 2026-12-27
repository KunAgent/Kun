import type { ReactElement, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUp,
  AtSign,
  BarChart3,
  ChevronDown,
  FolderOpen,
  LoaderCircle,
  Paperclip,
  Plus,
  Square
} from 'lucide-react'
import type { Room, RoomTask, SendRoomMessage } from '@shared/rooms-api'
import { isKunDirect } from './kun-direct'
import { RoomEmojiPicker } from './RoomEmojiPicker'
import { RoomPopover } from './RoomPopover'

export function RoomComposerToolbar({ room, tasks, taskId, repositoryId, rootRequestId, topicChoices,
  disabled, uploading, attachmentLimit, canSend, responding, onStop, onConnectProject, references,
  onAttach, onMention, onEmoji, onPoll, onTask, onRepository, onTopic, quickTools = false,
  intent, onIntent, recipientLabel, privateControls, modelControl, voiceControl }: {
  room: Room; tasks: RoomTask[]; taskId: string; repositoryId: string; rootRequestId?: string; topicTitle?: string
  topicChoices: Array<{ rootRequestId: string; title: string }>; showTopic: boolean; intent: SendRoomMessage['executionIntent']
  busy: boolean; uploading: boolean; disabled: boolean; attachmentLimit: boolean; canSend: boolean
  onAttach: () => void; onMention: () => void; onEmoji: (emoji: string) => void; onPoll: () => void
  onTask: (id: string) => void; onRepository: (id: string) => void; onTopic: (id: string) => void
  onIntent: (intent: SendRoomMessage['executionIntent']) => void
  references?: ReactNode; responding?: boolean; onStop?: () => void; onConnectProject?: () => void
  /** Desktop IM layout: frequent tools sit in the toolbar and leave the "+" menu. */
  quickTools?: boolean
  recipientLabel?: string; privateControls?: ReactNode; modelControl?: ReactNode; voiceControl?: ReactNode
}): ReactElement {
  const { t } = useTranslation('common')
  const privateChat = room.conversationKind === 'user_agent'
  return <div className="rooms-composer-toolbar">
    <div className="rooms-composer-toolbar-start">
    {quickTools ? <div className="rooms-composer-quick-tools">
      <RoomEmojiPicker onChoose={onEmoji} disabled={disabled} />
      {!privateChat ? <button type="button" aria-label={t('roomsMention')} title={t('roomsMention')} disabled={disabled} onClick={onMention}><AtSign size={16} /></button> : null}
      <button type="button" aria-label={t('roomsAttach')} title={t('roomsAttach')} disabled={disabled || attachmentLimit} onClick={onAttach}><Paperclip size={16} /></button>
      {!privateChat ? <button type="button" aria-label={t('roomsCreatePoll')} title={t('roomsCreatePoll')} disabled={disabled} onClick={onPoll}><BarChart3 size={16} /></button> : null}
    </div> : null}
    <RoomPopover label={t('roomsAddContext')} trigger={<Plus size={16} />} side="top"
      className="rooms-composer-context-popover" disabled={disabled}>
      {(close) => <div className="rooms-menu-list direct-composer-menu">
        {!quickTools ? <button type="button" aria-label={t('roomsAttach')} disabled={attachmentLimit} onClick={() => { close(); onAttach() }}><Paperclip size={16} />{t('roomsAttach')}</button> : null}
        {onConnectProject ? <button type="button" onClick={() => { close(); onConnectProject() }}><FolderOpen size={16} />{t('directConnectProject')}</button> : null}
        {references}
        {!quickTools && !privateChat ? <button type="button" onClick={() => { close(); onMention() }}><AtSign size={16} />{t('roomsMention')}</button> : null}
        {!quickTools ? <div className="direct-menu-emoji"><RoomEmojiPicker onChoose={(emoji) => { onEmoji(emoji); close() }} /><span>{t('directEmoji')}</span></div> : null}
        {!quickTools && !privateChat ? <button type="button" onClick={() => { close(); onPoll() }}><BarChart3 size={16} />{t('roomsCreatePoll')}</button> : null}
        {tasks.length ? <label>{t('roomsTaskReference')}<select aria-label={t('roomsTaskReference')} value={taskId} onChange={(event) => { onTask(event.target.value); close() }}>
          <option value="">{t('roomsNoTask')}</option>{tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
        </select></label> : null}
        {!privateChat && room.repositories.length ? <label>{t('roomsDefaultRepository')}<select aria-label={t('roomsDefaultRepository')} value={repositoryId} onChange={(event) => { onRepository(event.target.value); close() }}>
          <option value="">{t('roomsNoRepository')}</option>{room.repositories.map((repository) => <option key={repository.id} value={repository.id}>{repository.displayName}</option>)}
        </select></label> : null}
        {!privateChat && (topicChoices.length || rootRequestId) ? <label>{t('roomsTopic')}<select aria-label={t('roomsTopic')} value={rootRequestId ?? ''} onChange={(event) => { onTopic(event.target.value); close() }}>
          <option value="">{t('roomsNewTopic')}</option>{topicChoices.map((topic) => <option key={topic.rootRequestId} value={topic.rootRequestId}>{topic.title}</option>)}
        </select></label> : null}
      </div>}
    </RoomPopover>
    {privateChat ? privateControls : <>
      <label className="rooms-composer-intent"><select aria-label={t('roomsExecutionIntent')} value={intent}
        disabled={disabled} onChange={(event) => onIntent(event.target.value as SendRoomMessage['executionIntent'])}>
        <option value="auto">{t('roomsIntentAutoShort')}</option>
        <option value="discussion">{t('roomsIntentDiscussionShort')}</option>
        <option value="execute">{t('roomsIntentExecuteShort')}</option>
      </select><ChevronDown size={14} aria-hidden="true" /></label>
      <button type="button" className="rooms-composer-recipient" disabled={disabled} onClick={onMention}
        title={recipientLabel} aria-label={t('roomsMention')}><AtSign size={14} /><span>{recipientLabel || t('roomsAllMembers')}</span></button>
    </>}
    </div>
    <div className="direct-send-controls">
      {privateChat ? modelControl : null}
      {voiceControl}
      {uploading ? <LoaderCircle size={16} className="animate-spin" aria-label={t('roomsUploading')} /> : null}
      {responding && onStop ? <button type="button" className={'rooms-composer-send direct-stop' + (privateChat ? ' has-label' : '')}
        aria-label={t('directStop')} title={t('directStop')} onClick={onStop}><Square size={14} fill="currentColor" />
        {privateChat ? <span aria-hidden="true">{t('directStopShort')}</span> : null}</button> : null}
      {responding && canSend && isKunDirect(room) ? <button type="submit" className="kun-add-details" disabled={disabled}
        title={t('directSteerPlaceholder')}><ArrowUp size={16} /><span>{t('directAddDetails')}</span></button>
        : canSend || !responding ? <button type="submit" className="rooms-composer-send" disabled={disabled || !canSend} aria-label={t('roomsSend')} title={t('directSendShortcut')}><ArrowUp size={16} /></button> : null}
    </div>
  </div>
}
