const icon = `${import.meta.env.BASE_URL}images/brand/favicon.png`

export function BrandMark({ size = 16 }: { size?: number }) {
  return <img src={icon} alt="" width={size} height={size} className="shrink-0" />
}
