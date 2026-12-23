export default function LoadingScreen() {
  return (
    <main className="grid min-h-screen place-items-center bg-ink" role="status" aria-label="Loading">
      <span className="h-9 w-9 animate-spin rounded-full border-2 border-line border-t-lime" />
    </main>
  );
}
