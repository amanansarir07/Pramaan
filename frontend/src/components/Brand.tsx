import { SealCheckIcon } from '@phosphor-icons/react'

export default function Brand() {
  return <span className="wordmark">
    <span className="wordmark-symbol"><SealCheckIcon size={24} weight="duotone" aria-hidden="true" /></span>
    <span className="wordmark-text"><strong>Pramaan</strong><small lang="ne">प्रमाण</small></span>
  </span>
}
