'use client';
// The last resort (COM-23): the frame itself failed, so there is no menu, no language and no design
// system to rely on. Plain markup with its own few styles, in both languages; the page's error page
// (app/(app)/error.tsx) is what people normally see.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="de">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#f9f8f6', color: '#2e2c29' }}>
        <main
          style={{
            maxWidth: '28rem',
            margin: '0 auto',
            minHeight: '100dvh',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: '0.75rem',
            padding: '1.5rem',
          }}
        >
          <h1 style={{ fontSize: '1.5rem', margin: 0 }}>Etwas ist schiefgelaufen</h1>
          <p style={{ margin: 0 }}>
            Something went wrong. Deine letzten Eingaben wurden nicht gespeichert. Your last entries were not saved.
          </p>
          {error.digest ? <p style={{ margin: 0, fontSize: '0.8rem' }}>Referenz · Reference {error.digest}</p> : null}
          <button
            type="button"
            onClick={reset}
            style={{
              alignSelf: 'flex-start',
              padding: '0.6rem 1rem',
              borderRadius: '0.375rem',
              border: '1px solid #8a8780',
              background: '#fff',
              font: 'inherit',
              cursor: 'pointer',
            }}
          >
            Erneut versuchen · Try again
          </button>
        </main>
      </body>
    </html>
  );
}
