// NEXHR Shared Parameterized Letterhead & Document Primitives
// Font stack: Noto Sans Khmer + Battambang; Khmer-safe leading >= 1.65em.
// Supports layoutPreset: CAMBODIA_OFFICIAL | MODERN_EDITORIAL | COMPACT_A5
// Supports languageMode: BILINGUAL | KM_ONLY | EN_ONLY

#let pick-lang(mode, kh, en) = {
  if mode == "KM_ONLY" {
    kh
  } else if mode == "EN_ONLY" {
    en
  } else if kh != "" and en != "" {
    [#kh \ #text(size: 8.5pt, fill: rgb("#475569"))[#en]]
  } else if kh != "" {
    kh
  } else {
    en
  }
}

#let inline-lang(mode, kh, en) = {
  if mode == "KM_ONLY" {
    kh
  } else if mode == "EN_ONLY" {
    en
  } else if kh != "" and en != "" {
    [#kh / #en]
  } else if kh != "" {
    kh
  } else {
    en
  }
}

#let render-letterhead(data) = {
  let cfg = data.at("config", default: (:))
  let hdr = data.at("header", default: (:))
  let preset = data.at("layoutPreset", default: "CAMBODIA_OFFICIAL")
  let accent = rgb(data.at("accentHex", default: "#1D5E4C"))
  let mode = cfg.at("languageMode", default: "BILINGUAL")
  let logoPos = cfg.at("logoPosition", default: "left")
  let logoFile = hdr.at("logoFile", default: none)
  let branchSuffix = hdr.at("branchSuffix", default: none)
  let taxId = hdr.at("taxId", default: none)
  let nssfId = hdr.at("nssfId", default: none)
  let address = hdr.at("address", default: none)
  let phone = hdr.at("phone", default: none)

  let logoBox = if logoFile != none and logoFile != "" {
    image(logoFile, height: if preset == "COMPACT_A5" { 26pt } else { 36pt })
  } else {
    none
  }

  let brandBlock = [
    #if preset == "CAMBODIA_OFFICIAL" and mode != "EN_ONLY" [
      #text(size: 8pt, fill: rgb("#475569"))[ព្រះរាជាណាចក្រកម្ពុជា — ជាតិ សាសនា ព្រះមហាក្សត្រ] \
    ]
    #text(size: if preset == "COMPACT_A5" { 11pt } else { 13.5pt }, weight: "bold", fill: accent)[
      #inline-lang(mode, hdr.at("companyNameKh", default: ""), hdr.at("companyNameEn", default: ""))
    ]
    #if branchSuffix != none and branchSuffix != "" [
      \ #text(size: 8.5pt, weight: "semibold", fill: rgb("#334155"))[#branchSuffix]
    ]
    #if address != none or phone != none [
      \ #text(size: 7.5pt, fill: rgb("#475569"))[
        #if address != none { address }
        #if address != none and phone != none { "  |  " }
        #if phone != none { phone }
      ]
    ]
    #if taxId != none or nssfId != none [
      \ #text(size: 7.5pt, fill: rgb("#475569"))[
        #if taxId != none [TIN: #taxId]
        #if taxId != none and nssfId != none { "  |  " }
        #if nssfId != none [NSSF: #nssfId]
      ]
    ]
  ]

  let metaBlock = align(right)[
    #text(size: 8.5pt, weight: "bold", fill: rgb("#0f172a"))[Ref: #hdr.at("referenceNo", default: "")] \
    #text(size: 8pt, fill: rgb("#475569"))[Date: #hdr.at("issueDate", default: "")]
  ]

  if preset == "MODERN_EDITORIAL" {
    block(
      width: 100%,
      inset: (left: 10pt, y: 4pt),
      stroke: (left: 3pt + accent),
    )[
      #if logoPos == "center" [
        #align(center)[
          #if logoBox != none [#logoBox #v(4pt)]
          #brandBlock
          #v(2pt)
          #text(size: 8pt, fill: rgb("#475569"))[Ref: #hdr.at("referenceNo", default: "") | Date: #hdr.at("issueDate", default: "")]
        ]
      ] else if logoPos == "right" [
        #grid(columns: (1fr, auto), gutter: 10pt, brandBlock, align(right)[#if logoBox != none [#logoBox #v(3pt)] #metaBlock])
      ] else [
        #grid(columns: (auto, 1fr, auto), gutter: 10pt, align: horizon, if logoBox != none { logoBox } else { [] }, brandBlock, metaBlock)
      ]
    ]
  } else {
    if logoPos == "center" {
      align(center)[
        #if logoBox != none [#logoBox #v(4pt)]
        #brandBlock
        #v(3pt)
        #text(size: 8pt, fill: rgb("#475569"))[Ref: #hdr.at("referenceNo", default: "")  |  Date: #hdr.at("issueDate", default: "")]
      ]
    } else if logoPos == "right" {
      grid(
        columns: (1fr, auto),
        gutter: 12pt,
        brandBlock,
        align(right)[#if logoBox != none [#logoBox #v(4pt)] #metaBlock],
      )
    } else {
      grid(
        columns: (auto, 1fr, auto),
        gutter: 10pt,
        align: horizon,
        if logoBox != none { logoBox } else { [] },
        brandBlock,
        metaBlock,
      )
    }
  }

  v(4pt)
  line(length: 100%, stroke: (if preset == "MODERN_EDITORIAL" { 1.2pt } else { 0.8pt }) + accent)
  v(6pt)
  align(center)[
    #text(size: if preset == "COMPACT_A5" { 10.5pt } else { 12pt }, weight: "bold", fill: rgb("#0f172a"))[
      #inline-lang(mode, hdr.at("documentTitleKh", default: ""), hdr.at("documentTitleEn", default: ""))
    ]
  ]
  v(6pt)
}

#let render-body-blocks(data) = {
  let cfg = data.at("config", default: (:))
  let mode = cfg.at("languageMode", default: "BILINGUAL")
  let accent = rgb(data.at("accentHex", default: "#1D5E4C"))
  let blocks = data.at("blocks", default: ())

  for blk in blocks {
    if blk.at("enabled", default: true) {
      let hKh = blk.at("headingKh", default: "")
      let hEn = blk.at("headingEn", default: "")
      let bKh = blk.at("bodyKh", default: "")
      let bEn = blk.at("bodyEn", default: "")

      if hKh != "" or hEn != "" {
        text(size: 9.5pt, weight: "bold", fill: accent)[#inline-lang(mode, hKh, hEn)]
        v(2pt)
      }
      if mode != "EN_ONLY" and bKh != "" {
        par(leading: 1.65em)[#bKh]
      }
      if mode != "KM_ONLY" and bEn != "" {
        par(leading: 1.65em)[#text(fill: rgb("#334155"))[#bEn]]
      }
      v(6pt)
    }
  }
}

#let render-signatures-and-footer(data) = {
  let cfg = data.at("config", default: (:))
  let hdr = data.at("header", default: (:))
  let mode = cfg.at("languageMode", default: "BILINGUAL")
  let sigs = data.at("signatures", default: ())
  let cols = if sigs.len() == 3 { (1fr, 1fr, 1fr) } else { (1fr, 1fr) }
  let stampFile = hdr.at("stampFile", default: none)
  let showStamp = cfg.at("showCompanyStamp", default: true)
  let verify = data.at("verificationQrPayload", default: none)
  let footKh = data.at("footerNoteKh", default: "")
  let footEn = data.at("footerNoteEn", default: "")

  v(14pt)
  grid(
    columns: cols,
    gutter: 18pt,
    ..sigs.enumerate().map(((idx, sig)) => align(center)[
      #if idx == 0 and showStamp and stampFile != none and stampFile != "" [
        #image(stampFile, height: 32pt)
      ] else [
        #v(32pt)
      ]
      #line(length: 75%, stroke: 0.5pt + rgb("#64748b"))
      #v(3pt)
      #text(size: 8pt, weight: "semibold")[
        #inline-lang(mode, sig.at("roleKh", default: ""), sig.at("roleEn", default: ""))
      ]
    ]),
  )

  if footKh != "" or footEn != "" or (verify != none and verify != "") {
    v(10pt)
    line(length: 100%, stroke: 0.4pt + rgb("#cbd5e1"))
    v(4pt)
    grid(
      columns: (1fr, auto),
      gutter: 8pt,
      text(size: 7.5pt, fill: rgb("#475569"))[#inline-lang(mode, footKh, footEn)],
      if verify != none and verify != "" [
        #box(stroke: 0.4pt + rgb("#94a3b8"), inset: 4pt, radius: 2pt)[
          #text(size: 7pt, fill: rgb("#334155"))[Verify: #verify]
        ]
      ] else [],
    )
  }
}
