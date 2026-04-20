declare module 'plotly.js-dist-min' {
  import type * as Plotly from 'plotly.js'
  const PlotlyExport: typeof Plotly
  export default PlotlyExport
}

declare module 'jstat' {
  export const jStat: any
}
