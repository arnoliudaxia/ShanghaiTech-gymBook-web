<script setup>
import badmintonHero from '../assets/hero-badminton.webp'
import tableTennisHero from '../assets/hero-table-tennis.webp'
import tennisHero from '../assets/hero-tennis.webp'
import pickleballHero from '../assets/hero-pickleball.webp'
import volleyballHero from '../assets/hero-volleyball.webp'

defineProps({ sport: { type: String, required: true } })

const rasters = {
  badminton: badmintonHero,
  'table-tennis': tableTennisHero,
  tennis: tennisHero,
  pickleball: pickleballHero,
  volleyball: volleyballHero,
}
</script>

<template>
  <div class="hero-art" :data-sport="sport" aria-hidden="true">
    <img v-if="rasters[sport]" class="hero-photo" :src="rasters[sport]" alt="" />
    <svg v-else viewBox="0 0 845 368" preserveAspectRatio="xMaxYMax meet">
      <defs>
        <pattern id="strings" width="7" height="7" patternUnits="userSpaceOnUse">
          <path d="M0 0H7M0 0V7" fill="none" stroke="black" stroke-width="1.4"/>
        </pattern>
        <!-- Profile, jersey and planted legs share the same cut-paper highlights. -->
        <g id="profile">
          <path d="M-28 43-23 23Q-39 8-37-12L-45-8-39-24-46-22-32-34-36-39-16-40-21-47 3-42 0-49 19-40 17-45Q41-34 38-15L31-20 30-6 38 7 31 9 31 17 26 19 26 26Q24 32 7 30L4 46Z"/>
          <path fill="white" d="M-18 7Q-28-14-15-7L-10 0-4-19 6-13 3-23 22-16 19-23 30-17 28-10 17-10 30-5 36 6 28 7 29 12 17 14 26 17 23 23 4 18-10 6 1 22-15 13Z"/>
        </g>
        <g id="jersey">
          <path d="M-26 26Q-55 27-74 55L-91 98-48 116-40 104-42 145-55 165-44 168-59 191Q0 217 65 190L54 174 65 171 51 150 66 91 84 100 108 56Q74 23 29 29L7 25Z"/>
          <path fill="white" d="M-33 29Q-13 62 16 36L5 38-22 29ZM30 35Q73 39 96 64L84 60 72 75Q69 51 30 35ZM-81 88Q-70 48-41 42L-67 67-56 65ZM-45 75Q-16 108 46 83L22 97 43 96Q-5 117-25 103L-13 136ZM-36 133L-23 159 25 148-39 175-30 162ZM48 121L34 159 53 169 42 149Z"/>
        </g>
        <g id="stance">
          <path d="M-55 181Q-78 186-119 203L-193 223Q-214 225-221 246L-282 343-314 368H-235L-182 287-148 273-74 268-24 243 29 258 91 285 102 357 96 368H158L144 266Q142 250 124 236L56 179Z"/>
          <path fill="white" d="M-66 191L-167 231-97 220-130 234-45 205ZM-183 242L-163 264-195 275-254 340-205 253ZM-12 221L72 269 45 239 99 250 36 209 55 234ZM100 271L126 258 141 344 125 313 125 334Z"/>
        </g>
        <g id="hand">
          <path d="M-24-7-10-17 9-14 18-6 13 11-2 16-18 10Z"/>
          <path fill="white" d="M-16-7-9-13 7-9 11-3-5-6 1 4Z"/>
        </g>
      </defs>
      <path fill="var(--action)" d="M0 368 87 271 845 127V368Z"/>
      <path d="M45 318 845 157M205 368 845 231M408 210 506 368M753 146 845 202" stroke="white" stroke-width="3" fill="none"/>
      <g v-if="sport === 'swimming'">
        <!-- Freestyle recovery and bow wave -->
        <path d="M18 329 154 244 322 180 275 141 169 181 128 214 93 218 70 229 99 199 147 157 274 69Q294 56 315 78L425 171 492 202 627 189 757 218 802 247 740 242 629 235 510 276 272 341Z"/>
        <path fill="white" d="M149 172 288 87 355 142 292 111 305 134 283 123ZM213 235Q370 122 410 209L373 193 399 217Q341 179 213 235ZM520 233 624 202 742 228 619 215Z"/>
        <g transform="translate(475 172) rotate(29) scale(1.45)"><circle cy="-7" r="42"/><use href="#profile"/><path fill="white" d="M-42-19Q-8-73 32-27L3-40Z"/><path d="M-32-11H34V0H10L3-8H-32Z"/></g>
        <path fill="white" d="M0 301 259 249 211 282 460 227 403 268 717 239 540 277 567 256 287 329 333 296 70 354Z"/>
        <path d="M62 361 364 301 307 339 662 267 411 343 445 318 229 368 281 333Z"/>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.hero-art { position: absolute; right: 0; bottom: 0; width: 55%; height: 100%; pointer-events: none; }
.hero-art svg { width: 100%; height: 100%; display: block; }
.hero-photo {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 100%;
  height: auto;
  display: block;
}
@media (max-width: 800px) {
  .hero-art { position: relative; width: min(100%, 500px); height: auto; aspect-ratio: 845 / 368; margin-left: auto; }
  .hero-art svg { position: absolute; bottom: 0; }
}
</style>
