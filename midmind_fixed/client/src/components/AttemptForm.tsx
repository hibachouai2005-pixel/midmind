import { useState } from "react"

interface Props {
  onSubmitAttempt: (attempt: string) => Promise<void>
}

export default function AttemptForm({ onSubmitAttempt }: Props) {
  const [attempt, setAttempt] = useState("")

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()

    if (!attempt.trim()) return

    await onSubmitAttempt(attempt)
    setAttempt("")
  }

  return (
    <form onSubmit={handleSubmit}>
      <textarea
        value={attempt}
        onChange={(e) => setAttempt(e.target.value)}
        placeholder="Write your answer..."
        rows={4}
        style={{ width: "100%", marginTop: "20px" }}
      />
      <button type="submit" style={{ marginTop: "10px" }}>
        Submit Attempt
      </button>
    </form>
  )
}