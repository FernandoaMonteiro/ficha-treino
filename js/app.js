import { openDemo } from './demo.js';

import './appearance.js';

let week;

const days = document.querySelector('#days');
const exerciseList = document.querySelector('#exercises');
const rest = document.querySelector('#rest');

function buildExercise(exercise, index) {
  const card = document.createElement('li');
  card.className = 'exercise card';
  card.innerHTML = `
    <h3><span class="exercise-number"></span><span class="exercise-name"></span></h3>
    <div class="exercise-bottom">
      <dl class="metrics">
        <div><dt>Séries</dt><dd></dd></div>
        <div><dt>Repetições</dt><dd></dd></div>
        <div><dt>Descanso</dt><dd></dd></div>
      </dl>
      <button class="play" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button>
    </div>`;
  card.querySelector('.exercise-number').textContent = String(index + 1).padStart(2, '0');
  card.querySelector('.exercise-name').textContent = exercise.name;
  const [sets, reps, pause] = card.querySelectorAll('dd');
  sets.textContent = exercise.sets;
  reps.textContent = exercise.reps;
  pause.textContent = `${exercise.rest} s`;
  const play = card.querySelector('button');
  play.setAttribute('aria-label', `Ver demonstração de ${exercise.name}`);
  play.addEventListener('click', () => openDemo(exercise, play));
  for (const value of [exercise.observations,exercise.executionInstructions]) {
    if (!value) continue;
    const note=document.createElement('p');
    note.className='muted exercise-note';
    note.textContent=value;
    card.append(note);
  }
  return card;
}

function selectDay(index) {
  const workout = week[index];
  for (const [position, button] of Array.from(days.children).entries()) {
    button.setAttribute('aria-pressed', String(position === index));
  }
  document.querySelector('#weekday').textContent = workout.day;
  document.querySelector('#workout-title').textContent = workout.group;
  const count = workout.exercises.length;
  document.querySelector('#exercise-count').textContent = `${count} ${count === 1 ? 'exercício' : 'exercícios'}`;
  exerciseList.replaceChildren(...workout.exercises.map(buildExercise));
  rest.hidden = count > 0;
}

// Os dados privados usam a URL da ficha, mesmo quando o módulo vem do cache público.
export const ready=(async()=>{
  const {profile,week:workouts}=await import(new URL('./js/workouts.js',location.href));
  week=workouts;
  document.querySelector('#trainer').textContent = profile.trainer;
  document.querySelector('#student').textContent = profile.student;
  document.querySelector('#goal').textContent = profile.goal;
  week.forEach((workout, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = workout.short;
    button.setAttribute('aria-label', workout.day);
    button.addEventListener('click', () => selectDay(index));
    days.append(button);
  });
  selectDay((new Date().getDay() + 6) % 7);
})();

if (!document.querySelector('script[data-sheet-module]')) {
  void ready.catch(()=>{
    document.querySelector('#student').textContent='Não foi possível carregar sua ficha.';
    const retry=document.createElement('a');
    retry.href=location.href;
    retry.textContent='Tentar novamente';
    document.querySelector('#goal').replaceChildren(retry);
  });
}
