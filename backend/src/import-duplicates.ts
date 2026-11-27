export interface DuplicateCandidate<T> {
  id: string
  location: string
  values: Array<string | null>
  row: T
}

export interface DuplicateGroup<T> {
  id: string
  key: string[]
  candidates: Array<DuplicateCandidate<T>>
  resolved?: string
}

export class ImportRows<T> {
  private readonly groups = new Map<string, DuplicateGroup<T>>()
  private readonly fingerprints = new Set<string>()
  private duplicateRows = 0

  constructor(private readonly mode: 'review-key' | 'keep-identical' = 'review-key') {}

  add(key: string[], candidate: DuplicateCandidate<T>) {
    const fingerprint = JSON.stringify(candidate.row)
    if (this.fingerprints.has(fingerprint)) { this.duplicateRows++; return }
    this.fingerprints.add(fingerprint)
    const token = this.mode === 'keep-identical' ? fingerprint : JSON.stringify(key)
    const group = this.groups.get(token)
    if (group) group.candidates.push(candidate)
    else this.groups.set(token, { id: candidate.id, key, candidates: [candidate] })
  }

  result() {
    const rows: T[] = []
    const duplicates: Array<DuplicateGroup<T>> = []
    for (const group of this.groups.values()) {
      if (group.candidates.length === 1) rows.push(group.candidates[0]!.row)
      else duplicates.push(group)
    }
    return { rows, duplicates, ...(this.duplicateRows ? { duplicateRows: this.duplicateRows } : {}) }
  }
}
