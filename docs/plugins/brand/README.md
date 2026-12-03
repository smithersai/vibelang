# `brand` plugin

Nominal `brand` declarations, `is` narrowing on brands, and program-global brands. The `brand` pack lowers brand declarations to ordinary TypeScript branded types and validators through the `tsgo` `contentMappers` pipeline, and its `checkFile` analyzer reports the project-wide brand rules (`BR8301`, `BR8305`, `BR8306`).

## Specifications

- [`brand` declarations, `is` narrowing, and program-global brands](brand-declarations.md) — declaration forms, `is` narrowing, global brand uniqueness, and diagnostics (from VIP-83).
