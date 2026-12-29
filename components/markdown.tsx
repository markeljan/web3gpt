import type { FC } from "react"
import { memo } from "react"
import type { Options } from "react-markdown"
import ReactMarkdown from "react-markdown"

type MarkdownProps = Options & {
  className?: string
}

const MarkdownWrapper: FC<MarkdownProps> = ({ className, ...props }) => (
  <div className={className}>
    <ReactMarkdown {...props} />
  </div>
)

export const MemoizedReactMarkdown: FC<MarkdownProps> = memo(
  MarkdownWrapper,
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    prevProps.className === nextProps.className &&
    prevProps.components === nextProps.components
)
