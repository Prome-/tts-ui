import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { initConfig } from './lib/config.js'
import './index.css'

// Resolve service locations before the first render, so no request uses a
// default that might be wrong for this deployment.
initConfig().then(() => {
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
})
