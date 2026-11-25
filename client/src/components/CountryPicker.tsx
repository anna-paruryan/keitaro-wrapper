import { useId, useMemo, useRef, useState } from 'react'
import FloatingList from '@/components/FloatingList'
import type { Country } from '@/types'

type Props = {
    id?: string
    countries: Country[] // справочник из /api/meta (ISO 3166-1)
    value: string[] // выбранные коды: ['MX', 'AU']
    onChange: (codes: string[]) => void
}

const SPLIT = /[\s,;]+/
const MAX_SUGGESTIONS = 50
// Частая ошибка: UK вместо GB. Без синонима на «uk» первой подсказкой была бы Украина.
const ALIASES: Record<string, string> = { UK: 'GB' }
const toCode = (token: string) => ALIASES[token] ?? token

/**
 * Выбор стран вместо свободного текста: добавить можно только страну из справочника,
 * поэтому XX в форму не попадёт. Ищет по названию и по коду, понимает вставку «MX, AU, RO».
 */
export default function CountryPicker({ id, countries, value, onChange }: Props) {
    const [text, setText] = useState('')
    const [open, setOpen] = useState(false)
    const [active, setActive] = useState(0)
    const [unknown, setUnknown] = useState<string[]>([])
    const boxRef = useRef<HTMLDivElement>(null)
    const listId = useId()

    const byCode = useMemo(() => new Map(countries.map((c) => [c.code, c])), [countries])

    const suggestions = useMemo(() => {
        const q = text.trim().toLowerCase()
        const free = countries.filter((c) => !value.includes(c.code))
        if (!q) return free.slice(0, MAX_SUGGESTIONS)
        const code = toCode(q.toUpperCase())
        // точное совпадение кода выше всех, потом начало названия, потом всё остальное
        const rank = (c: Country) =>
            c.code === code ? 0 : c.name.toLowerCase().startsWith(q) ? 1 : c.code.toLowerCase().startsWith(q) ? 2 : 3
        return free
            .filter((c) => c.code === code || c.code.toLowerCase().startsWith(q) || c.name.toLowerCase().includes(q))
            .sort((a, b) => rank(a) - rank(b))
            .slice(0, MAX_SUGGESTIONS)
    }, [countries, value, text])

    function add(codes: string[]) {
        const next = [...value]
        for (const code of codes) if (!next.includes(code)) next.push(code)
        if (next.length !== value.length) onChange(next)
    }

    function pick(c: Country) {
        add([c.code])
        setText('')
        setActive(0)
        setUnknown([])
    }

    // «mx, AU;xx» -> добавляем MX и AU, про XX говорим, что такой страны нет
    function addTyped(raw: string) {
        const tokens = raw.split(SPLIT).map((t) => toCode(t.trim().toUpperCase())).filter(Boolean)
        add(tokens.filter((t) => byCode.has(t)))
        setUnknown(tokens.filter((t) => !byCode.has(t)))
    }

    const listOpen = open && suggestions.length > 0

    return (
        <div className="ac">
            <div ref={boxRef} className="input country-picker" onClick={() => boxRef.current?.querySelector('input')?.focus()}>
                {value.map((code) => (
                    <span key={code} className="tag country-picker__chip" title={byCode.get(code)?.name}>
                        {code}
                        <button
                            type="button"
                            className="country-picker__remove"
                            aria-label={`Remove ${byCode.get(code)?.name ?? code}`}
                            onClick={() => onChange(value.filter((c) => c !== code))}
                        >
                            ×
                        </button>
                    </span>
                ))}
                <input
                    id={id}
                    className="country-picker__input"
                    placeholder={value.length ? '' : 'Mexico, AU…'}
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={listOpen}
                    aria-controls={listOpen ? listId : undefined}
                    value={text}
                    onChange={(e) => {
                        setText(e.target.value)
                        setActive(0)
                        setOpen(true)
                        if (unknown.length) setUnknown([])
                    }}
                    onPaste={(e) => {
                        const pasted = e.clipboardData.getData('text')
                        if (SPLIT.test(pasted.trim())) {
                            e.preventDefault() // список кодов: разбираем сразу
                            addTyped(pasted)
                        }
                    }}
                    onFocus={() => setOpen(true)}
                    onBlur={() => setOpen(false)}
                    onKeyDown={(e) => {
                        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault()
                            const step = e.key === 'ArrowDown' ? 1 : -1
                            setOpen(true)
                            setActive((i) => (i + step + suggestions.length) % Math.max(suggestions.length, 1))
                        } else if (e.key === 'Enter' || e.key === ',') {
                            if (!text.trim()) return // пустое поле: Enter отправляет форму как обычно
                            e.preventDefault()
                            const exact = byCode.get(toCode(text.trim().toUpperCase())) // набрали код целиком: «mx»
                            if (exact) pick(exact)
                            else if (suggestions[active]) pick(suggestions[active])
                            else {
                                addTyped(text) // «mx au» или «XX»: известные добавим, про остальные скажем
                                setText('')
                            }
                        } else if (e.key === 'Backspace' && !text && value.length) {
                            onChange(value.slice(0, -1))
                        } else if (e.key === 'Escape') {
                            setOpen(false)
                        }
                    }}
                />
            </div>

            {listOpen && (
                <FloatingList anchor={boxRef} id={listId}>
                    {suggestions.map((c, i) => (
                        <li
                            key={c.code}
                            role="option"
                            aria-selected={i === active}
                            className={`ac__item${i === active ? ' ac__item--active' : ''}`}
                            onMouseEnter={() => setActive(i)}
                            onMouseDown={(e) => {
                                e.preventDefault() // фокус остаётся в поле: можно выбирать дальше
                                pick(c)
                            }}
                        >
                            <b>{c.code}</b> {c.name}
                        </li>
                    ))}
                </FloatingList>
            )}

            {unknown.length > 0 && (
                <span className="field__error" role="alert">
                    Unknown country code{unknown.length > 1 ? 's' : ''}: {unknown.join(', ')}
                </span>
            )}
        </div>
    )
}
