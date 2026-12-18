# Licenses

## Tacet engine and weights

The engine (`models/*/engine*.wasm`, compiled from `engine/tacet.c` in the
Tacet repository) and the model weights (`models/*/weights.bin`) were written
and trained by Stream. The model was trained from a random start: no weights
were initialised from, or distilled from, another model. It doesn't use any
FastEnhancer code or weights.

## Training data

Only data that allows commercial use was used for training:

| Source | Use | License |
| --- | --- | --- |
| [HiFiTTS-2](https://huggingface.co/datasets/nvidia/hifitts-2) | speech | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [Hi-Fi Multi-Speaker English TTS (HiFi-TTS)](https://www.openslr.org/109/) | speech | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [CSTR VCTK Corpus](https://datashare.ed.ac.uk/handle/10283/3443), Centre for Speech Technology Research, University of Edinburgh | speech | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [VocalSet](https://zenodo.org/records/1442513), Wilkins et al. | singing | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [FSD50K](https://zenodo.org/records/4060432), Fonseca et al., clips under CC0 or CC BY only | noise | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |

FSD50K clips under CC BY-NC or Sampling+ were left out. `CREDITS-FSD50K.tsv`
credits each CC BY clip (Freesound URL, title, uploader, license).

## processor.js

The AudioWorklet processor is adapted from the SDK's FastEnhancer processor,
which derives from `fastenhancer-web`
(https://github.com/ryyr-ry/fastenhancer-web):

MIT License

Copyright (c) 2025 fastenhancer-web contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
