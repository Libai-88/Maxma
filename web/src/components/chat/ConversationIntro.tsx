import type { ReactNode, Ref } from 'react'
import { AnimatePresence, motion, useIsPresent, type Variants } from 'motion/react'
import { EmptyHeroHeading } from './KannaEmptyState'
import { WelcomeScreen } from './WelcomeScreen'

const exitVariants: Variants = {
  leave: { opacity: 0, y: -12, transition: { duration: 0.18, ease: [0.2, 0, 0, 1] } },
  leaveSuggestions: { opacity: 0, y: 14, scale: 0.985, transition: { duration: 0.15, ease: [0.2, 0, 0, 1] } },
}

function IntroRegion({
  children,
  ref,
  suggestions = false,
}: {
  children: ReactNode
  ref?: Ref<HTMLDivElement>
  suggestions?: boolean
}) {
  const present = useIsPresent()

  return (
    <motion.div
      ref={ref}
      className="flow-root shrink-0"
      inert={!present}
      aria-hidden={!present || undefined}
      data-chat-intro={suggestions ? 'suggestions' : 'heading'}
      variants={exitVariants}
      exit={suggestions ? 'leaveSuggestions' : 'leave'}
    >
      {children}
    </motion.div>
  )
}

interface IntroProps {
  sessionId: string
  show: boolean
  launching: boolean
}

export function ConversationHeading({ sessionId, show, launching, kanna }: IntroProps & { kanna: boolean }) {
  if (!show && !launching) return null

  return (
    <AnimatePresence key={sessionId} initial={false} mode="popLayout">
      {show && <IntroRegion key="heading"><EmptyHeroHeading kanna={kanna} /></IntroRegion>}
    </AnimatePresence>
  )
}

export function ConversationSuggestions({
  sessionId,
  show,
  launching,
  desk,
  onStart,
}: IntroProps & { desk: boolean; onStart: (message: string) => void }) {
  if (!show && !launching) return null

  return (
    <AnimatePresence key={sessionId} initial={false} mode="popLayout">
      {show && <IntroRegion key="suggestions" suggestions><WelcomeScreen desk={desk} onStart={onStart} /></IntroRegion>}
    </AnimatePresence>
  )
}
