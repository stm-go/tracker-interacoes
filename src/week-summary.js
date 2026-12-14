import { businessDate } from '../server/week-calendar.mjs';

const weekdays = ['SEG','TER','QUA','QUI','SEX'];

// Do not invent a day, interaction or response for incomplete legacy logs.
export function summarizeWeek(logs) {
    const source = Array.isArray(logs) ? logs : [];
    const days = weekdays.map(day => {
        const matches = source.flatMap((log,index)=>log?.day === day ? [{log,index}] : []);
        const match = matches.length === 1 ? matches[0] : null;
        if (!match || typeof match.log.done !== 'boolean' || typeof match.log.confirmed !== 'boolean'
            || (match.log.confirmed && !match.log.done)) {
            return {day,index:null,done:null,confirmed:null,label:'Não informado'};
        }
        const {done,confirmed} = match.log;
        return {day,index:match.index,done,confirmed,
            label:confirmed ? 'Resposta recebida' : done ? 'Interação realizada' : 'Sem interação'};
    });
    const valid = source.length === weekdays.length && days.every(day=>day.index !== null);
    return {days,interactions:valid ? days.filter(day=>day.done).length : null,
        responses:valid ? days.filter(day=>day.confirmed).length : null};
}

export function closedWeekTitle(weekStart, now = new Date()) {
    const monday = new Date(`${businessDate(now)}T00:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7 - 7);
    return weekStart === monday.toISOString().slice(0,10) ? 'Semana anterior' : 'Última semana encerrada';
}
