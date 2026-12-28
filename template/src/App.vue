<script setup>
import { computed, ref } from 'vue'
import { Tabletop, createTabletop } from '@pincast/placecard-kit/vue'
import { checkIn } from './check-in.js'
import { config, demo, source } from './tabletop.js'

const tabletop = createTabletop(config)
const note = computed(() => {
  if (tabletop.error.value) return tabletop.error.value.message || String(tabletop.error.value)
  if (source.value === 'sample') return 'Sample cards. Add a key to go live.'
  if (source.value === 'live') return 'Live from the Pincast API.'
  return 'Loading the cards.'
})

const code = ref('')
const busy = ref(false)
const failed = ref(false)
const answer = ref('')
const said = computed(() => answer.value || (demo.value ? 'These are the cards of PINCAST_ACTOR in .env, until you collect one.' : ''))

async function collect() {
  if (busy.value) return
  busy.value = true
  failed.value = false
  try {
    // Loading the cards makes this browser's guest. A quick code waits for the load under way, and tries one more if that fails.
    if (!tabletop.collection.value && !(await tabletop.load())) await tabletop.load()
    const { recorded, title, first } = await checkIn(code.value)
    code.value = ''
    if (recorded) await tabletop.load()
    answer.value = recorded ? `You collected ${title}${first ? '' : ' again'}.` : `With a key, this would collect ${title}.`
  } catch (error) {
    failed.value = true
    answer.value = error.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <p class="lantern-note" :class="{ 'is-error': tabletop.error.value }" role="status">{{ note }}</p>
  <form class="lantern-check-in" @submit.prevent="collect">
    <label for="code">Code on the plaque</label>
    <input id="code" v-model="code" required autocomplete="off" autocapitalize="characters" spellcheck="false">
    <button type="submit" :disabled="busy">Collect</button>
    <p :class="{ 'is-error': failed }" role="status">{{ said }}</p>
  </form>
  <Tabletop :tabletop="tabletop" />
</template>
