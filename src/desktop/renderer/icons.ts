// All glyphs share a 24-unit drawing grid and are inserted as inline SVG.
// Only these static paths are drawn, never markup from a conversation.
const paths:Record<string,string>={
    map:'M9 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 8v4M5 16v-4h14v4M2 16h6v6H2zM16 16h6v6h-6z',
    live:'M21 11.5a8.5 8.5 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 21l1.3-4.5A8 8 0 0 1 3 12a9 9 0 0 1 18-.5ZM7.5 11.5h1.8l1.7-3.3 2 6.5 1.7-3.2h1.8',
    link:'M10 13a4.8 4.8 0 0 0 7 .1l3-3a4.8 4.8 0 0 0-6.8-6.8l-1.8 1.8M14 11a4.8 4.8 0 0 0-7-.1l-3 3a4.8 4.8 0 1 0 6.8 6.8l1.8-1.8',
    book:'M12 6C9 4 6 3.8 2 4.6v14c4-.8 7-.6 10 1.4 3-2 6-2.2 10-1.4v-14c-4-.8-7-.6-10 1.4Zm0 0v14M6 9l2.5.6M6 12.5l2.5.6',
    usage:'M4 20V10h3v10zm6.5 0V4h3v16zm6.5 0v-7h3v7z',
    settings:'M10 2h4l.6 2.6 2.1 1.2 2.6-.7 2 3.6-1.9 1.9v2.8l1.9 1.9-2 3.6-2.6-.7-2.1 1.2L14 22h-4l-.6-2.6-2.1-1.2-2.6.7-2-3.6 1.9-1.9v-2.8L2.7 8.7l2-3.6 2.6.7 2.1-1.2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
    navy:'M20.6 14.2A9 9 0 0 1 9.8 3.4 9 9 0 1 0 20.6 14.2ZM17 2v6m-3-3h6m1 4v2m-1-1h2',
    dark:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-9v18m0-9 6-6m-6 11 8.5-8.5M12 8l4-4m-1 16 5-5',
    light:'M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM12 1.5v3M12 19.5v3M1.5 12h3m15 0h3M4.6 4.6l2.1 2.1m10.6 10.6 2.1 2.1m-14.8 0 2.1-2.1M17.3 6.7l2.1-2.1',
    spark:'M9.5 4c1.4 6.3 2.2 7.1 8.5 8.5-6.3 1.4-7.1 2.2-8.5 8.5C8.1 14.7 7.3 13.9 1 12.5 7.3 11.1 8.1 10.3 9.5 4ZM18.5 1v7M15 4.5h7M20 16v5m-2.5-2.5h5',
    chat:'M20.8 10.8a8.8 8.8 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 20l1.3-4.5A8.5 8.5 0 0 1 12 2.8a8.6 8.6 0 0 1 8.8 8ZM8 11h.2m3.7 0h.2m3.7 0h.2',
    pulse:'M2 12h5l3-8 4 16 3-8h5',
    play:'M6 4.8q0-1.8 1.7-.9l12 7q1.7 1.1 0 2.2l-12 7q-1.7.9-1.7-.9Z',
    pause:'M8 5v14m8-14v14',
    sync:'M4 10a8 8 0 0 1 14-3l2 3m0-6v6h-6m6 4a8 8 0 0 1-14 3l-2-3m0 6v-6h6',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3.3 2.2',
    cache:'M3 6c0-5 18-5 18 0s-18 5-18 0Zm0 0v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0',
    feather:'m3 21 12-12M6 18l1-7 7-7a4.3 4.3 0 1 1 6 6l-2 2h-4l2 2-3 3Z',
    tool:'M21 6a6 6 0 0 1-7.6 7.5l-7.2 7.2a2.2 2.2 0 0 1-3-3l7.2-7.2A6 6 0 0 1 18 3l-4 4 3 3Z',
    check:'m4 12 5 5L20 6',done:'m1.5 12 5 5L17 6M10 15l2 2L22.5 6',
    down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',close:'M6 6l12 12M6 18 18 6',plus:'M12 4v16M4 12h16',
    search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
    model:'M6 5h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM9 9h6v6H9zM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
    shield:'M12 2 3.5 5v6q0 7.5 8.5 11 8.5-3.5 8.5-11V5ZM8 12l2.5 2.5 5.5-6',
    lock:'M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM12 14v3',
    layers:'m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
    pin:'m14 3 7 7-3 1-4 4-1 4-8-8 4-1 4-4ZM9 15l-6 6',
    globe:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3q-8 9 0 18 8-9 0-18Z',
    user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',
    palette:'M12 21a9 9 0 1 1 9-9q0 4-4 4h-2q-2 0-1 2.5 1 2.5-2 2.5ZM7 11h.6M10 7h.6M15 7.5h.6M17 11h.6',
    send:'M21 3 3 10.5l7 3.5 3.5 7ZM10 14 21 3',
    wallet:'M19 8V4L5 6Q3 6 3 8v10q0 2 2 2h14q2 0 2-2V9q0-1-1-1H3m18 5h-5v3h5',
    timer:'M20 14a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM9 2h6m-3 0v4m0 8 3-4m3-2 2-2',
    incoming:'M12 3v13M6 10l6 6 6-6M4 17v4h16v-4',
    power:'M12 2v9M6 5a9 9 0 1 0 12 0',
    wave:'M2 7q5 4 10 0t10 0M2 12q5 4 10 0t10 0M2 17q5 4 10 0t10 0'
}
const ns='http://www.w3.org/2000/svg'
export function icon(name:string){
    const svg=document.createElementNS(ns,'svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('class','icon')
    svg.setAttribute('aria-hidden','true')
    const path=document.createElementNS(ns,'path')
    path.setAttribute('d',paths[name]??paths.spark!)
    svg.append(path)
    return svg
}
export function decorate(root:ParentNode=document){
    root.querySelectorAll<HTMLElement>('[data-icon]').forEach(el=>el.prepend(icon(el.dataset.icon!)))
    root.querySelectorAll('summary').forEach(el=>el.append(icon('right')))
    root.querySelectorAll('.select').forEach(el=>el.append(icon('down')))
}
