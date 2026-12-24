#let data = json(sys.inputs.data)

#set page(
  paper: "a4",
  margin: (top: 14mm, bottom: 14mm, left: 14mm, right: 14mm),
)

#set text(
  font: ("Noto Sans Khmer", "Battambang"),
  size: 9pt,
  lang: "km",
)

#let money-usd(v) = "$" + str(calc.round(float(v), digits: 2))
#let money-khr(v) = str(int(calc.round(float(v), digits: 0))) + " ៛"

// Header
#grid(
  columns: (1fr, auto),
  gutter: 12pt,
  [
    #text(size: 13pt, weight: "bold")[#data.companyNameKh] \
    #text(size: 10.5pt, weight: "bold", fill: rgb("#1f2937"))[#data.companyNameEn] \
    #text(size: 8.5pt, fill: rgb("#4b5563"))[ប័ណ្ណបើកប្រាក់បៀវត្ស / Employee Payslip]
  ],
  align(right)[
    #text(size: 9pt, weight: "bold")[Period: #data.payPeriod] \
    #text(size: 8.5pt, fill: rgb("#374151"))[Payslip \##data.payslipSeq] \
    #text(size: 8pt, fill: rgb("#4b5563"))[NBC FX Rate: 1 USD = #data.nbcFxRate ៛]
  ],
)

#line(length: 100%, stroke: 0.8pt + rgb("#0f172a"))
#v(5pt)

// Employee Metadata
#table(
  columns: (1.2fr, 1.8fr, 1.2fr, 1.8fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  fill: (col, _row) => if col == 0 or col == 2 { rgb("#f8fafc") } else { none },
  [ឈ្មោះបុគ្គលិក / Name], [#data.employeeNameKh \ #text(size: 8pt, fill: rgb("#475569"))[#data.employeeNameEn]],
  [អត្តលេខ / Emp Code], [#data.employeeCode],
  [ផ្នែក / Department], [#data.department],
  [តួនាទី / Position], [#data.position],
  [កាលបរិច្ឆេទបើក / Pay Date], [#data.payDate],
  [កិច្ចសន្យា / Contract], [#data.contractType],
)

#v(6pt)

// 1. Earnings & Statutory Additions (Exact Integer KHR — Zero Back-Multiplication)
#text(size: 9.5pt, weight: "bold")[១. ប្រាក់ចំណូល និងប្រាក់បំណាច់ / Earnings & Statutory Additions]
#v(2.5pt)
#table(
  columns: (2.8fr, 1fr, 1.2fr, 1.2fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  align: (left, right, right, right),
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Hours/Qty*], [*USD*], [*KHR*],
  [ប្រាក់បៀវត្សមូលដ្ឋាន / Base Salary], [—], [#money-usd(data.baseSalaryUsd)], [#money-khr(data.baseSalaryKhr)],
  [ថែមម៉ោងថ្ងៃ / Day OT (05:00–22:00)], [#data.dayOtHours h], [#money-usd(data.dayOtPayUsd)], [#money-khr(data.dayOtPayKhr)],
  [ថែមម៉ោងយប់ / Night OT (22:00–05:00)], [#data.nightOtHours h], [#money-usd(data.nightOtPayUsd)], [#money-khr(data.nightOtPayKhr)],
  [ប្រាក់ឧបត្ថម្ភផ្សេងៗ / Allowances], [—], [#money-usd(data.allowancesUsd)], [#money-khr(data.allowancesKhr)],
  [ប្រាក់រង្វាន់ / Bonus], [—], [#money-usd(data.bonusUsd)], [#money-khr(data.bonusKhr)],
  [ប្រាក់បំណាច់អតីតភាព / Prakas 443 Seniority], [UDC], [#money-usd(data.prakas443SeniorityUsd)], [#money-khr(data.prakas443SeniorityKhr)],
  [ប្រាក់បំណាច់បញ្ចប់កិច្ចសន្យា / FDC 5% Severance], [Art. 73], [#money-usd(data.fdcSeveranceUsd)], [#money-khr(data.fdcSeveranceKhr)],
  [*សរុបចំណូលជាប់ពន្ធ / Gross Salary*], [—], [*#money-usd(data.grossPayUsd)*], [*#money-khr(data.grossPayKhr)*],
  [*សរុបចំណូល និងប្រាក់បំណាច់ / Total Additions*], [—], [*#money-usd(data.totalEarningsUsd)*], [*#money-khr(data.totalEarningsKhr)*],
)

#v(6pt)

// 2. Employee Deductions (Exact Integer KHR)
#text(size: 9.5pt, weight: "bold")[២. ការកាត់កងបុគ្គលិក / Employee Deductions]
#v(2.5pt)
#table(
  columns: (2.8fr, 1fr, 1.2fr, 1.2fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  align: (left, right, right, right),
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Rate/Note*], [*USD*], [*KHR*],
  [ប.ស.ស. សោធននិវត្តន៍ / NSSF Pension (Employee)], [EE 2.0%], [#money-usd(data.nssfPensionEmployeeUsd)], [#money-khr(data.nssfPensionEmployeeKhr)],
  [ពន្ធលើប្រាក់បៀវត្ស / GDT Tax on Salary (ToS)], [Progressive], [#money-usd(data.gdtTosUsd)], [#money-khr(data.gdtTosKhr)],
  [កាត់កងកម្ចី / Loan & Arrears Deduction], [Deduction], [#money-usd(data.loanDeductionUsd)], [#money-khr(data.loanDeductionKhr)],
  [កាត់កងប្រាក់បុរេប្រទាន / Staff Advance Deduction], [FIFO], [#money-usd(data.advanceDeductionUsd)], [#money-khr(data.advanceDeductionKhr)],
  [*សរុបការកាត់កងបុគ្គលិក / Total Employee Deductions*], [—], [*#money-usd(data.totalDeductionsUsd)*], [*#money-khr(data.totalDeductionsKhr)*],
)

#v(6pt)

// 3. Employer Statutory Contributions (Non-Deducted from Employee Net Pay)
#text(size: 9.5pt, weight: "bold")[៣. ភាគទាននិយោជក / Employer Statutory Contributions]
#v(2.5pt)
#table(
  columns: (2.8fr, 1fr, 1.2fr, 1.2fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  align: (left, right, right, right),
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Rate/Note*], [*USD*], [*KHR*],
  [ប.ស.ស. ហានិភ័យការងារ / NSSF Employment Injury], [ER 0.8%], [#money-usd(data.nssfEmploymentInjuryUsd)], [#money-khr(data.nssfEmploymentInjuryKhr)],
  [ប.ស.ស. ថែទាំសុខភាព / NSSF Health Care], [ER 2.6%], [#money-usd(data.nssfHealthCareUsd)], [#money-khr(data.nssfHealthCareKhr)],
  [ប.ស.ស. សោធននិវត្តន៍ / NSSF Pension (Employer)], [ER 2.0%], [#money-usd(data.nssfPensionEmployerUsd)], [#money-khr(data.nssfPensionEmployerKhr)],
  [ពន្ធលើអត្ថប្រយោជន៍បន្ថែម / GDT Fringe Benefit Tax], [ER 20.0%], [#money-usd(data.fbtEmployerUsd)], [#money-khr(data.fbtEmployerKhr)],
  [*សរុបភាគទាននិយោជក / Total Employer Contributions*], [—], [*#money-usd(data.totalEmployerContribUsd)*], [*#money-khr(data.totalEmployerContribKhr)*],
)

#v(8pt)

// Net Pay Highlight Box
#rect(
  width: 100%,
  fill: rgb("#0f172a"),
  inset: 9pt,
  radius: 4pt,
)[
  #grid(
    columns: (1fr, auto),
    align: (left + horizon, right + horizon),
    text(fill: white, size: 10.5pt, weight: "bold")[ប្រាក់បៀវត្សសុទ្ធត្រូវបើក / NET PAY],
    text(fill: white, size: 11.5pt, weight: "bold")[#money-usd(data.netPayUsd)  |  #money-khr(data.netPayKhr)],
  )
]

#v(12pt)
#grid(
  columns: (1fr, 1fr),
  gutter: 24pt,
  align(center)[
    #line(length: 70%, stroke: 0.5pt + rgb("#64748b"))
    #v(2pt)
    #text(size: 8pt)[ហត្ថលេខាអ្នកគ្រប់គ្រង / Employer Signature]
  ],
  align(center)[
    #line(length: 70%, stroke: 0.5pt + rgb("#64748b"))
    #v(2pt)
    #text(size: 8pt)[ហត្ថលេខាបុគ្គលិក / Employee Signature]
  ],
)
