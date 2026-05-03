import { useState } from "react"

interface Props {
  onAsk: (question: string) => Promise<void>
}

export default function QuestionInput({ onAsk }: Props) {
  const [question, setQuestion] = useState("")

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()

    if (!question.trim()) return

    await onAsk(question.trim())
    setQuestion("")
  }

  return (
    <form onSubmit={handleSubmit}>
      <textarea
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder="Ask your question..."
        rows={4}
        style={{ width: "100%", padding: "10px" }}
      />
      <button type="submit" style={{ marginTop: "12px" }}>
        Ask (Get Hint)
      </button>
    </form>
  )
}