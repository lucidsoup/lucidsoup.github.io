// The JUCE plug-ins that run in the page: slug -> folder. Made by juce_web's deploy.sh.
window.JUCE_WEB_PLUGINS = {
  "hydra": "hydra/",
  "blackwidow": "blackwidow/",
  "mischief": "mischief/",
  "grainstorm": "grainstorm/",
  "loop-repeat": "loop-repeat/",
  "euclid-rings": "euclid-rings/",
  "mindbloom": "mindbloom/",
  "syrup-vox": "syrup-vox/",
  "spectraeye": "spectraeye/",
  "osc-link": "osc-link/",
  "the-pantry": "the-pantry/",
  "kelp": "kelp/",
  "snap-to-c": "snap-to-c/",
  "nectar": "nectar/",
  "feral": "feral/",
  "gorgon": "gorgon/",
  "time-chamber": "time-chamber/",
  "vesper": "vesper/",
  "ember": "ember/",
  "mirage": "mirage/",
  "shard": "shard/",
  "synapse": "synapse/",
  "squelch": "squelch/",
  "orbit": "orbit/",
  "souploop": "souploop/",
  "scratchsoup": "scratchsoup/"
};
// What a plug-in can't do in a page, said in its store sheet.
window.JUCE_WEB_LIMITS = {
  "the-pantry": "In a page it can't find or host your other plug-ins, so its jars stay empty.",
  "osc-link": "In a page it can't send or receive OSC: a web page has no network sockets.",
};
