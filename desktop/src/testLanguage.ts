import { beforeEach } from 'vitest'
import { setLanguage } from './i18n'

// Existing UI fixtures assert the Russian copy regardless of the developer's OS.
beforeEach(() => setLanguage('ru'))
