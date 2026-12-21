import { FileText, X } from 'lucide-react'
import type { MessageAttachment } from '@shared/types'
import { Tooltip } from './Tooltip'

export interface ComposerAttachmentsStripProps {
  attachments: MessageAttachment[]
  onRemove: (attachmentId: string) => void
  onPreviewImage: (image: { src: string; name: string }) => void
}

export function ComposerAttachmentsStrip({
  attachments,
  onRemove,
  onPreviewImage,
}: ComposerAttachmentsStripProps) {
  if (!attachments.length) return null
  return (
    <div className="composer-attachments">
      {attachments.map((att) => (
        <div className={`composer-attach-item ${att.kind === 'image' ? 'is-image' : ''}`} key={att.id}>
          {att.kind === 'image' && att.previewDataUrl ? (
            <Tooltip content={`点击查看大图：${att.name}`}>
              <button
                type="button"
                className="composer-attach-img-btn"
                onClick={() => onPreviewImage({ src: att.previewDataUrl!, name: att.name })}
              >
                <img src={att.previewDataUrl} alt={att.name} />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content={att.name}>
              <span className="composer-attach-file">
                <FileText size={14} />
                <span>{att.name}</span>
              </span>
            </Tooltip>
          )}
          <button
            type="button"
            className="composer-attach-remove"
            aria-label={`移除附件 ${att.name}`}
            onClick={() => onRemove(att.id)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}
