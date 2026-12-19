export interface ProviderPreset {
  id: string
  label: string
  baseUrl: string
}

export const PRESETS: ProviderPreset[] = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  { id: 'moonshot', label: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1' },
  { id: 'cerebras', label: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'together', label: 'Together', baseUrl: 'https://api.together.xyz/v1' },
  { id: 'fireworks', label: 'Fireworks', baseUrl: 'https://api.fireworks.ai/inference/v1' },
  { id: 'minimax', label: 'MiniMax', baseUrl: 'https://api.minimax.chat/v1' },
  { id: 'novita', label: 'Novita', baseUrl: 'https://api.novita.ai/v3/openai' },
  { id: 'nvidia', label: 'NVIDIA', baseUrl: 'https://integrate.api.nvidia.com/v1' },
  { id: 'x', label: 'xAI', baseUrl: 'https://api.x.ai/v1' },
  { id: 'xiaomimimo', label: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com' },
  // Magpie 本机网关：用户在 magpie 里配好各家订阅/key 后，这里一条就接入全部。
  { id: 'magpie', label: 'Magpie 网关', baseUrl: 'http://127.0.0.1:3425/v1' },
]

export interface ProviderFormState {
  label: string
  provider_type: string
  base_url: string
  api_key: string
  supports_vision: boolean
}

export function createEmptyProviderForm(): ProviderFormState {
  return { label: '', provider_type: 'openai', base_url: PRESETS[0].baseUrl, api_key: '', supports_vision: false }
}
