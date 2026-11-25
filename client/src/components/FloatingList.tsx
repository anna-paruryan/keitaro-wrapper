import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

const MAX_HEIGHT = 260
const GAP = 4 // между полем и списком
const MARGIN = 8 // до края окна

type Placement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number }

function measure(anchor: HTMLElement): Placement {
    const r = anchor.getBoundingClientRect()
    const below = window.innerHeight - r.bottom - GAP - MARGIN
    const above = r.top - GAP - MARGIN
    // снизу не помещается, а сверху места больше: открываем вверх
    if (below < MAX_HEIGHT && above > below) {
        return { left: r.left, width: r.width, bottom: window.innerHeight - r.top + GAP, maxHeight: Math.min(MAX_HEIGHT, above) }
    }
    return { left: r.left, width: r.width, top: r.bottom + GAP, maxHeight: Math.min(MAX_HEIGHT, Math.max(below, 120)) }
}

type Props = {
    anchor: RefObject<HTMLElement | null> // поле, под которым показываем список
    id?: string
    children: ReactNode
}

/**
 * Список подсказок под полем ввода.
 *
 * Рисуется в document.body (портал) с position: fixed, поэтому его не обрезает
 * overflow у карточки потока и не перекрывают соседние карточки. Раньше список жил
 * внутри карточки, и у поля внизу карточки было видно 34 px из 260.
 */
export default function FloatingList({ anchor, id, children }: Props) {
    const [pos, setPos] = useState<Placement | null>(null)

    useLayoutEffect(() => {
        const el = anchor.current
        if (!el) return
        const update = () => setPos(measure(el))
        update()
        // capture: ловим прокрутку любого контейнера, а не только окна
        window.addEventListener('scroll', update, true)
        window.addEventListener('resize', update)
        // поле может поменять размер, пока список открыт (например, в него добавили страну)
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
        observer?.observe(el)
        return () => {
            window.removeEventListener('scroll', update, true)
            window.removeEventListener('resize', update)
            observer?.disconnect()
        }
    }, [anchor])

    if (!pos) return null

    return createPortal(
        <ul
            id={id}
            role="listbox"
            className="ac__list ac__list--floating"
            style={{
                position: 'fixed',
                left: pos.left,
                width: pos.width,
                right: 'auto',
                top: pos.top ?? 'auto',
                bottom: pos.bottom ?? 'auto',
                maxHeight: pos.maxHeight,
                overflowY: 'auto',
                margin: 0,
                zIndex: 1000,
            }}
        >
            {children}
        </ul>,
        document.body,
    )
}
