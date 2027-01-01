const icon = `${import.meta.env.BASE_URL}images/brand/favicon.png`

export function BrandMark() {
  return <img src={icon} alt="" width={16} height={16} className="size-4 shrink-0" />
}
