export interface UploadReviewSummary {
  id: string
  kind: 'product-images' | 'promotion'
  originalName: string
  groups: number
  rows: number
}

export interface UploadReview extends UploadReviewSummary {
  headers: string[]
  groupIndex: number
  group: {
    id: string
    key: string[]
    totalRows: number
    candidatePage: number
    candidatePages: number
    differentColumns: number[]
    candidates: Array<{ id: string, location: string, values: Array<string | null> }>
  } | null
}

export interface UploadSession {
  id: string
  kind: 'product-images' | 'operations' | 'promotion'
  originalName: string
  status: string
  processedRows: number
  totalRows: number
  revertedRows: number
  protectedRows: number
}

export interface UploadHistory {
  lastUpload: UploadSession | null
  activeUploads: UploadSession[]
}
