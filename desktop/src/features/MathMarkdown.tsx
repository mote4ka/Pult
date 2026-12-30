import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import { answerUrl } from './AnswerLink'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import 'katex/dist/katex.min.css'

// Convert the two LaTeX delimiter styles Codex emits. Keep examples literal in code.
function delimiters(source: string) {
  const tokens = /(^ {0,3}(`{3,}|[~]{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[ \t]*$|(?![\s\S]))|(`+)[^`]*?\3|\\\[[\s\S]*?\\\]|\\\([^\n]*?\\\)|^\$\$[^\n]+?\$\$[ \t]*$)/gm
  return source.replace(tokens, part => {
    if (part.startsWith('\\(')) return '$' + part.slice(2, -2).trim() + '$'
    if (part.startsWith('\\[') || part.startsWith('$$')) {
      return '\n\n$$\n' + part.trim().slice(2, -2).trim() + '\n$$\n\n'
    }
    return part
  })
}

export default function MathMarkdown({ text, components }: { text: string, components: Components }) {
  return <Markdown skipHtml urlTransform={answerUrl} remarkPlugins={[gfm, math]} rehypePlugins={[[katex, {
    trust: false, maxExpand: 500, maxSize: 20, strict: 'ignore', throwOnError: false,
  }]]} components={components}>{delimiters(text)}</Markdown>
}
