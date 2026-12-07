/** Shown while a project page loads. Shapes match the real layout so nothing jumps when data arrives. */
export default function Loading() {
  return (
    <div className="appear-late" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="skeleton h-8 w-56 mb-3" />
      <div className="skeleton h-5 w-96 max-w-full mb-8" />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="panel p-5 space-y-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-6" style={{ width: `${90 - i * 12}%` }} />
          ))}
        </div>
        <div className="panel p-5 grid grid-cols-2 gap-5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <div className="skeleton h-4 w-24" />
              <div className="skeleton h-8 w-20" />
            </div>
          ))}
        </div>
      </div>
      <div className="panel p-5 mt-5">
        <div className="skeleton h-40" />
      </div>
    </div>
  )
}
