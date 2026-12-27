export type LocalModel = { name: string, digest: string }
const fast = 'Fast', coding = 'Coding'
type Role = typeof fast | typeof coding

const technologies=new Set([
  'python','javascript','typescript','node.js','nodejs','rust','java','golang','c++','c#',
  'html','css','sql','sqlite','postgresql','react','docker','git','regex','api','fastapi',
  'bash','swift','kotlin','pytest','pandas','npm','backend','frontend','программирование'
])
const codePatterns=[
  /`{3}|=>|\b(?:def|class|function|const|let|var|fn)\s+\w+|\bselect\b[^\n]{1,250}\bfrom\b/iu,
  /\b(?:print|console\.log|printf)\s*\(|\b\w+(?:Error|Exception):|\btraceback\b/iu,
  /\b(?:debug|refactor|implement|unit tests?|code|programming|algorithm)\b/iu,
  /\b(?:write|fix|create|build|optimize)\b.{0,50}\b(?:function|app|script|tests?|program|query|website)\b/iu,
  /(?:^|[^\p{L}])(?:программирован|скрипт|отлад|рефактор|алгоритм|регулярн\p{L}* выражени|репозитори)/iu,
  /(?:^|[^\p{L}])(?:баг(?:а|и|ов)?|питон[ае]?|функци[юяий])(?!\p{L})/iu,
  /(?:напиши|создай|исправ|почини|сгенерируй|объясни|допиши|проверь|разбери|оптимизируй|перепиши|реализуй|сделай).{0,55}(?<!\p{L})(?:код(?!\p{L})|программ[уы]|класс|метод|тесты|приложение|сайт|бота|запрос к базе)/iu,
  /(?:в коде|ревью кода|стек вызовов|баз[аеуы] данных|юнит[ -]?тест)/iu
]
const reasoning=/пошагов|по шагам|докажи|доказательств|спроектируй|архитектур|проанализируй|обоснуй|разработай план|step[ -]by[ -]step|trade[ -]offs|prove that|design a system|analy[sz]e/iu
const continuation=/^(?:(?:а |и )?(?:теперь )?(?:продолж|дополни|поясни|повтори|уточни|почему[?!. ]*$|подробнее|исправь|сделай короче|ещ[её]|добавь|перепиши)|continue\b|explain that\b|go on\b|why[?!. ]*$|try again\b)/iu

function isCode(input: string) {
  const tokens=input.toLowerCase().match(/node\.js|c\+\+|c#|[\p{L}\p{N}_]+/gu)||[]
  return tokens.some(word=>technologies.has(word)) || codePatterns.some(pattern=>pattern.test(input))
}

export function followsUp(text: string) {
  const question = text.trim()
  return question.length <= 180 && continuation.test(question)
}

export type Workload = 'General' | 'Coding' | 'Reasoning'

export function workload(text: string): [Workload, string] {
  const input=text.trim().normalize('NFKC')
  if(isCode(input))
    return ['Coding','Код или разработка']
  if(reasoning.test(input) || (input.match(/^[ \t]*(?:[-*•]|\d+[.)])[ \t]+\S/gm)||[]).length>=3 ||
      (input.match(/\?+/g)||[]).length>=3)
    return ['Reasoning','Анализ или несколько шагов']
  if(input.length>=1200) return ['Reasoning','Большой объём текста']
  return ['General','Короткий запрос']
}

export function classify(text: string, context: string, last?: Role): [Role, string] {
  const [kind,reason]=workload(text.trim()+'\n'+context)
  if (kind!=='General') return [coding,reason]
  if(last && !context && followsUp(text))
    return [last,'Продолжение предыдущего ответа']
  return [fast,reason]
}


export function same(a: LocalModel, b: LocalModel) {
  return a.name === b.name && a.digest === b.digest
}

export function codingModel(models: LocalModel[]) {
  return models.find(m => m.name === 'qwen2.5-coder:7b') ??
    models.find(m => /cod(er|e)/i.test(m.name))
}

export function route(models: LocalModel[], choice: string, input: string, last?: LocalModel) {
  if (choice) return { model: models.find(m => m.name === choice), reason: 'Ручной выбор' }
  const quick = models.find(m => m.name === 'qwen2.5:1.5b') ??
    models.find(m => !/cod(er|e)/i.test(m.name)) ?? models[0]
  const dev = codingModel(models) ?? quick
  if (!quick || !dev) return { model: undefined, reason: 'Нет доступных моделей' }
  if (same(quick, dev)) return { model: quick, reason: 'Одна модель для обоих профилей' }
  const previous = last && (same(last, quick) ? fast : same(last, dev) ? coding : undefined)
  const [role, reason] = classify(input, '', previous)
  return { model: role === coding ? dev : quick, reason: role + ' · ' + reason }
}
