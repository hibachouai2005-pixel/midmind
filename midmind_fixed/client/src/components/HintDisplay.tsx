interface Props {
  hint?: string
}

export default function HintDisplay({ hint }: Props) {
  if (!hint) {
    return <p>No hint yet.</p>
  }

  return (
    <div>
      <h2>Hint</h2>
      <p>{hint}</p>
    </div>
  )
}