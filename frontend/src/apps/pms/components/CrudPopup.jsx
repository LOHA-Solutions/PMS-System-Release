import { useState } from 'react'
import FormDialog from './FormDialog.jsx'

// Existing form state and validation remain owned by the feature page.
export default function CrudPopup({
  title,
  busy = false,
  error,
  notice,
  onOpen,
  closeWhen = false,
  children,
}) {
  const [open, setOpen] = useState(false)
  if (open && closeWhen && !busy) setOpen(false)
  return (
    <>
      <button
        type="button"
        className="primary"
        aria-haspopup="dialog"
        disabled={busy}
        onClick={() => {
          onOpen?.()
          setOpen(true)
        }}
      >
        {title}
      </button>
      <FormDialog
        open={open}
        title={title}
        busy={busy}
        error={error}
        onClose={() => setOpen(false)}
      >
        {notice && <p role="status">{notice}</p>}
        {children}
      </FormDialog>
    </>
  )
}
