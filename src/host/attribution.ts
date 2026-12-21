import { APP_IDENTITY, attributionHeaders } from '@deepseek-ai/dsh-llm'
import manifest from '../../package.json' with { type: 'json' }

export function providerHeaders() {
  return attributionHeaders({
    product: manifest.name,
    version: manifest.version,
    url: manifest.homepage,
    suffix: APP_IDENTITY.suffix,
  })
}
