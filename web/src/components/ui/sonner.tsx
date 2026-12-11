import { useEffect, useState } from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

function isDarkTheme(): boolean {
  if (typeof document === "undefined") return true
  return document.documentElement.classList.contains("dark")
}

/** Solid Glass 没有 next-themes provider：跟随 <html> 的 dark 类，切主题后 toast 一起变。 */
const Toaster = ({ ...props }: ToasterProps) => {
  const [dark, setDark] = useState(isDarkTheme)
  useEffect(() => {
    const sync = () => setDark(isDarkTheme())
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    window.addEventListener("storage", sync)
    return () => {
      observer.disconnect()
      window.removeEventListener("storage", sync)
    }
  }, [])
  return (
  <Sonner
    theme={dark ? "dark" : "light"}
    className="toaster group"
    icons={{
      success: <CircleCheckIcon className="size-4" />,
      info: <InfoIcon className="size-4" />,
      warning: <TriangleAlertIcon className="size-4" />,
      error: <OctagonXIcon className="size-4" />,
      loading: <Loader2Icon className="size-4 animate-spin" />,
    }}
    style={
      {
        "--normal-bg": "var(--popover)",
        "--normal-text": "var(--popover-foreground)",
        "--normal-border": "var(--border)",
        "--normal-bg-hover": "var(--accent)",
        "--border-radius": "var(--radius-lg)",
      } as React.CSSProperties
    }
    {...props}
  />
  )
}

export { Toaster }
