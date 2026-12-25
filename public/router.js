// Shared by the draft preview and the server. No I/O or model calls.
const fast='ollama-fast', coding='ollama-coding'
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

function isCode(input) {
  const tokens=input.toLowerCase().match(/node\.js|c\+\+|c#|[\p{L}\p{N}_]+/gu)||[]
  return tokens.some(word=>technologies.has(word)) || codePatterns.some(pattern=>pattern.test(input))
}

function classify(text,context,last) {
  const question=text.trim()
  const input=(question+'\n'+context).normalize('NFKC')
  if(isCode(input))
    return [coding,'Код или разработка']
  if(reasoning.test(input) || (input.match(/^[ \t]*(?:[-*•]|\d+[.)])[ \t]+\S/gm)||[]).length>=3 ||
      (input.match(/\?+/g)||[]).length>=3)
    return [coding,'Анализ или несколько шагов']
  if(input.trim().length>=1200) return [coding,'Большой объём текста']
  if(last && !context && question.length<=180 && continuation.test(question))
    return [last,'Продолжение предыдущего ответа']
  return [fast,'Короткий запрос']
}

export function routeLocal(text,context,profiles,lastTurn) {
  const ready=profiles.filter(p=>p.provider==='ollama' && [fast,coding].includes(p.id) &&
    p.enabled && p.ready && p.identity)
  if(!ready.length) return {reason:'Включите и проверьте Fast или Coding'}
  if(ready.length===1) return {target:ready[0],reason:'Доступна только одна локальная модель'}
  const last=ready.find(p=>lastTurn?.state==='done' && p.id===lastTurn.profile && p.seen===lastTurn.id)
  const [preferred,reason]=classify(text,context,last?.id)
  return {target:ready.find(p=>p.id===preferred),reason}
}
