'use client';

import React, { useEffect, useState } from 'react';
import { Check, HelpCircle, Mic, MicOff, Plus, Search, X, PlusCircle, Calculator, Trash2, Sparkles, Clock, Droplets, RotateCcw } from 'lucide-react';
import type { FoodItem, FoodUnit, MealSlot } from '@/types/nutrifit';
import type { DescribeFoodResult } from '@/lib/ai-engine';
import { AddCustomFoodModal } from '@/components/AddCustomFoodModal';

interface FoodLogModalProps {
  open: boolean;
  onClose: () => void;
  defaultMealSlot?: MealSlot;
  defaultDate?: string;
  initialMode?: 'manual' | 'voice' | 'describe';
  initialQuery?: string;
  onSaved: () => void;
}

const UNITS: Array<{ value: FoodUnit; label: string }> = [
  { value: 'serving', label: 'Serving' },
  { value: 'bowl', label: 'Bowl (Katori)' },
  { value: 'piece', label: 'Piece' },
  { value: 'g', label: 'Grams (g)' },
  { value: 'ml', label: 'Millilitres (ml)' },
  { value: 'cup', label: 'Cup' },
  { value: 'slice', label: 'Slice' },
  { value: 'tbsp', label: 'Tablespoon (tbsp)' },
  { value: 'tsp', label: 'Teaspoon (tsp)' },
];

export function FoodLogModal({
  open,
  onClose,
  defaultMealSlot = 'lunch',
  defaultDate,
  initialMode = 'manual',
  initialQuery = '',
  onSaved,
}: FoodLogModalProps) {
  const [mode, setMode] = useState<'manual' | 'voice' | 'describe'>(initialMode);
  const [mealSlot, setMealSlot] = useState<MealSlot>(defaultMealSlot);
  const [query, setQuery] = useState('');
  const [foods, setFoods] = useState<FoodItem[]>([]);
  const [selectedFood, setSelectedFood] = useState<FoodItem | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [unit, setUnit] = useState<FoodUnit>('bowl');
  const [extraGheeTsp, setExtraGheeTsp] = useState<number>(0);
  const [showGuide, setShowGuide] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Describe AI state
  const [describeText, setDescribeText] = useState('');
  const [describing, setDescribing] = useState(false);
  const [describeResult, setDescribeResult] = useState<DescribeFoodResult | null>(null);
  const [clarifyingAnswers, setClarifyingAnswers] = useState<Record<string, string>>({});
  const [extraAccuracyNote, setExtraAccuracyNote] = useState('');

  // Custom food modal
  const [showCustomFood, setShowCustomFood] = useState(false);
  
  // Track items added in this session for meal summary
  const [mealItems, setMealItems] = useState<
    Array<{
      food: FoodItem;
      quantity: number;
      unit: FoodUnit;
      weightGrams: number;
      calories: number;
      proteinG: number;
      carbsG: number;
      fatG: number;
      oilGheeGrams: number;
    }>
  >([]);

  // Voice state
  const [transcript, setTranscript] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceItems, setVoiceItems] = useState<
    Array<{
      foodId?: string;
      name: string;
      quantity: number;
      unit: FoodUnit;
      weightGrams: number;
      calories: number;
      proteinG: number;
      carbsG: number;
      fatG: number;
      oilGheeGrams: number;
    }>
  >([]);
  const [voiceQuestions, setVoiceQuestions] = useState<string[]>([]);

  useEffect(() => {
    setMode(initialMode);
    setMealSlot(defaultMealSlot);
    if (initialQuery) {
      setDescribeText(initialQuery);
    }
  }, [initialMode, defaultMealSlot, initialQuery, open]);

  useEffect(() => {
    if (!open) return;
    fetch(`/api/foods?q=${encodeURIComponent(query)}`)
      .then((r) => r.json())
      .then((d) => setFoods(d.foods || []))
      .catch(() => {});
  }, [open, query]);

  if (!open) return null;

  const computeMultiplier = (food: FoodItem, qty: number, u: FoodUnit): number => {
    if (u === food.servingUnit) return qty / (food.servingSize || 1);
    if (u === 'g' || u === 'ml') return qty / Math.max(1, food.weightGrams);
    if (u === 'bowl') return (qty * 150) / Math.max(1, food.weightGrams);
    if (u === 'cup') return (qty * 200) / Math.max(1, food.weightGrams);
    if (u === 'tbsp') return (qty * 15) / Math.max(1, food.weightGrams);
    if (u === 'tsp') return (qty * 5) / Math.max(1, food.weightGrams);
    return qty / (food.servingSize || 1);
  };

  const handleSelectFood = (food: FoodItem) => {
    setSelectedFood(food);
    setQuantity(food.servingSize);
    setUnit(food.servingUnit);
    setExtraGheeTsp(0);
    setError('');
  };

  const handleSaveManual = async () => {
    if (!selectedFood) return;
    setSaving(true);
    setError('');
    try {
      const mult = computeMultiplier(selectedFood, quantity, unit);
      const gheeCalories = extraGheeTsp * 45;
      const gheeFat = extraGheeTsp * 5;
      const weightGrams = Math.round(selectedFood.weightGrams * mult + extraGheeTsp * 5);
      const calories = Math.round(selectedFood.calories * mult + gheeCalories);
      const proteinG = Number((selectedFood.proteinG * mult).toFixed(1));
      const carbsG = Number((selectedFood.carbsG * mult).toFixed(1));
      const fatG = Number((selectedFood.fatG * mult + gheeFat).toFixed(1));
      const oilGheeGrams = Number((selectedFood.oilOrGheeIncludedG * mult + extraGheeTsp * 5).toFixed(1));

      const res = await fetch('/api/food-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logDate: defaultDate,
          mealSlot,
          foodId: selectedFood.id,
          foodName:
            extraGheeTsp > 0
              ? `${selectedFood.name} (+${extraGheeTsp} tsp ghee/oil)`
              : selectedFood.name,
          quantity,
          unit,
          weightGrams,
          calories,
          proteinG,
          carbsG,
          fatG,
          loggingMethod: 'manual',
          confidence: selectedFood.confidence === 'verified' ? 'verified' : 'ai_confirmed_estimate',
          oilGheeGrams,
        }),
      });
      if (!res.ok) throw new Error('Failed to save food log');

      // Track for meal summary
      setMealItems((prev) => [
        ...prev,
        {
          food: selectedFood,
          quantity,
          unit,
          weightGrams,
          calories,
          proteinG,
          carbsG,
          fatG,
          oilGheeGrams,
        },
      ]);

      setSelectedFood(null);
      setQuantity(1);
      setUnit('bowl');
      setExtraGheeTsp(0);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleCustomFoodCreated = (food: FoodItem) => {
    // Auto-select the newly created food
    setSelectedFood(food);
    setQuantity(food.servingSize);
    setUnit(food.servingUnit);
    setExtraGheeTsp(0);
    setShowCustomFood(false);
  };

  const handleRemoveMealItem = (index: number) => {
    setMealItems((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClearMeal = () => {
    setMealItems([]);
  };

  const handleStartVoice = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
    };
    const Rec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Rec) {
      setError('Browser speech recognition is unavailable here. Type what you ate below and tap Parse!');
      return;
    }
    const recognition = new Rec();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    setListening(true);
    setError('');
    recognition.onresult = (e) => {
      const text = e.results[0]?.[0]?.transcript || '';
      setTranscript(text);
    };
    recognition.onerror = () => {
      setListening(false);
      setError('Microphone permission denied or unavailable. You can type what you ate below.');
    };
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  const handleParseVoice = async () => {
    if (!transcript.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/ai/voice-parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not parse speech');
      setVoiceItems(data.items || []);
      setVoiceQuestions(data.clarifyingQuestions || []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveVoiceItems = async () => {
    if (voiceItems.length === 0) return;
    setSaving(true);
    try {
      const res = await fetch('/api/food-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logDate: defaultDate,
          mealSlot,
          items: voiceItems.map((it) => ({
            foodId: it.foodId,
            foodName: it.name,
            quantity: it.quantity,
            unit: it.unit,
            weightGrams: it.weightGrams,
            calories: it.calories,
            proteinG: it.proteinG,
            carbsG: it.carbsG,
            fatG: it.fatG,
            loggingMethod: 'voice',
            confidence: 'ai_confirmed_estimate',
            oilGheeGrams: it.oilGheeGrams,
          })),
        }),
      });
      if (!res.ok) throw new Error('Failed to save voice entries');

      // Track for meal summary
      setMealItems((prev) => [
        ...prev,
        ...voiceItems.map((it) => ({
          food: {
            id: it.foodId || `voice-${Date.now()}`,
            name: it.name,
            calories: it.calories,
            proteinG: it.proteinG,
            carbsG: it.carbsG,
            fatG: it.fatG,
            weightGrams: it.weightGrams,
            servingSize: it.quantity,
            servingUnit: it.unit,
            oilOrGheeIncludedG: it.oilGheeGrams,
          } as FoodItem,
          quantity: it.quantity,
          unit: it.unit,
          weightGrams: it.weightGrams,
          calories: it.calories,
          proteinG: it.proteinG,
          carbsG: it.carbsG,
          fatG: it.fatG,
          oilGheeGrams: it.oilGheeGrams,
        })),
      ]);

      setVoiceItems([]);
      setTranscript('');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDescribeFood = async (withClarifications = false) => {
    const trimmed = describeText.trim();
    if (!trimmed || describing) return;
    setDescribing(true);
    setError('');
    try {
      const answerLines = Object.entries(clarifyingAnswers)
        .map(([qId, ans]) => {
          const qObj = describeResult?.clarifyingQuestions?.find((q) => q.id === qId);
          return qObj ? `${qObj.question}: ${ans}` : ans;
        });
      if (extraAccuracyNote.trim()) {
        answerLines.push(`Extra note: ${extraAccuracyNote.trim()}`);
      }
      const clarifications = withClarifications && answerLines.length > 0 ? answerLines.join(' | ') : undefined;

      const res = await fetch('/api/ai/describe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: trimmed, clarifications }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not analyze food description');
      setDescribeResult(data as DescribeFoodResult);
      if (!withClarifications) {
        setClarifyingAnswers({});
        setExtraAccuracyNote('');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDescribing(false);
    }
  };

  const handleSaveDescribedItems = async () => {
    if (!describeResult || describeResult.items.length === 0) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/food-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logDate: defaultDate,
          mealSlot,
          items: describeResult.items.map((it) => ({
            foodId: it.foodId,
            foodName: it.name,
            quantity: it.quantity,
            unit: it.unit,
            weightGrams: it.weightGrams,
            calories: it.calories,
            proteinG: it.proteinG,
            carbsG: it.carbsG,
            fatG: it.fatG,
            loggingMethod: 'ai_describe',
            confidence: 'ai_confirmed_estimate',
            oilGheeGrams: it.oilGheeGrams,
          })),
        }),
      });
      if (!res.ok) throw new Error('Failed to save described food items');
      setDescribeResult(null);
      setDescribeText('');
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const previewMult = selectedFood ? computeMultiplier(selectedFood, quantity, unit) : 1;

  return (
    <>
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-md p-4 animate-fade-in">
      <div className="bg-white w-full max-w-lg rounded-[28px] max-h-[84dvh] flex flex-col shadow-2xl border border-[#E7E3D8] animate-scale-in overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3.5 border-b border-[#F1EFEA]">
          <div>
            <h2 className="font-display text-lg font-bold text-[#1C1917]">Log Pure-Veg Meal</h2>
            <p className="text-xs text-[#8C827A]">Search Indian foods or speak naturally</p>
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-[#FAF8F5] border border-[#E7E3D8] flex items-center justify-center text-[#8C827A] hover:text-[#1C1917] tactile-press-sm cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Meal Slot + Mode Switch */}
        <div className="px-6 pt-3 pb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1.5 bg-[#FAF8F5] border border-[#E7E3D8]/60 p-1 rounded-full">
            {(['breakfast', 'lunch', 'snacks', 'dinner'] as MealSlot[]).map((slot) => (
              <button
                key={slot}
                onClick={() => setMealSlot(slot)}
                className={`px-3 py-1 rounded-full text-xs font-semibold capitalize transition-all cursor-pointer tactile-press-sm ${
                  mealSlot === slot ? 'bg-[#B45309] text-white shadow-xs' : 'text-[#78716C] hover:text-[#1C1917]'
                }`}
              >
                {slot}
              </button>
            ))}
          </div>

          <div className="flex gap-1 bg-[#FAF8F5] border border-[#E7E3D8]/60 p-1 rounded-full">
            <button
              onClick={() => setMode('manual')}
              className={`px-3 py-1 rounded-full text-xs font-semibold cursor-pointer tactile-press-sm ${
                mode === 'manual' ? 'bg-[#1C1917] text-white shadow-xs' : 'text-[#78716C]'
              }`}
            >
              Manual
            </button>
            <button
              onClick={() => setMode('describe')}
              className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1 cursor-pointer tactile-press-sm ${
                mode === 'describe' ? 'bg-[#B45309] text-white shadow-xs' : 'text-[#B45309]'
              }`}
            >
              <Sparkles className="w-3 h-3" /> Describe
            </button>
            <button
              onClick={() => setMode('voice')}
              className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1 cursor-pointer tactile-press-sm ${
                mode === 'voice' ? 'bg-[#1C1917] text-white shadow-xs' : 'text-[#78716C]'
              }`}
            >
              <Mic className="w-3 h-3" /> Voice
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-3 space-y-4">
          {error && (
            <div className="p-3 rounded-2xl bg-[#fee2e2] text-[#dc2626] text-xs font-semibold">{error}</div>
          )}

          {mode === 'manual' ? (
            <>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#a08a6a] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search roti, moong dal, paneer, thepla, soya..."
                    className="tactile-input w-full pl-10 pr-4 py-2.5 text-sm"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide((v) => !v)}
                  className="px-3 py-2.5 rounded-2xl bg-[#fff3e0] text-[#c05800] text-xs font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  Portion Guide
                </button>
              </div>

              {showGuide && (
                <div className="p-3.5 rounded-2xl bg-[#fff3e0] border border-[#ffe0b2] text-xs text-[#a04800] space-y-1">
                  <p className="font-bold">Beginner Indian Portion Guide:</p>
                  <p>• 1 Standard Katori / Bowl = ~150 ml / 150–180g cooked dal or sabzi</p>
                  <p>• 1 Homemade Phulka Roti = ~30g (~85 kcal without ghee)</p>
                  <p>• 1 tsp Ghee or Oil = 5g (+45 kcal) • 1 tbsp = 15g (+135 kcal)</p>
                  <p>• Paneer/Tofu: 100g ≈ size of a deck of cards</p>
                </div>
              )}

              {selectedFood ? (
                <div className="tactile-card-white p-4 space-y-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#f5f2e0] text-[#713600]">
                        {selectedFood.state} • {selectedFood.confidence}
                      </span>
                      <h3 className="font-display font-bold text-base mt-1 text-[#38240d]">{selectedFood.name}</h3>
                      <p className="text-xs text-[#a08a6a]">Source: {selectedFood.source}</p>
                    </div>
                    <button
                      onClick={() => setSelectedFood(null)}
                      className="text-xs font-semibold text-[#c05800] underline cursor-pointer"
                    >
                      Change
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-[#713600] block mb-1">Quantity</label>
                      <input
                        type="number"
                        step="0.25"
                        min="0.25"
                        value={quantity}
                        onChange={(e) => setQuantity(Math.max(0.25, Number(e.target.value)))}
                        className="tactile-input w-full px-3 py-2 text-sm font-semibold"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-[#713600] block mb-1">Unit</label>
                      <select
                        value={unit}
                        onChange={(e) => setUnit(e.target.value as FoodUnit)}
                        className="tactile-input w-full px-3 py-2 text-sm font-semibold"
                      >
                        {UNITS.map((u) => (
                          <option key={u.value} value={u.value}>
                            {u.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-[#713600] block mb-1.5">
                      Extra Ghee / Cooking Oil added? ({extraGheeTsp} tsp = +{extraGheeTsp * 45} kcal)
                    </label>
                    <div className="flex gap-2">
                      {[0, 0.5, 1, 2].map((tsp) => (
                        <button
                          key={tsp}
                          type="button"
                          onClick={() => setExtraGheeTsp(tsp)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer ${
                            extraGheeTsp === tsp
                              ? 'bg-[#fff3e0] text-[#c05800] border border-[#c05800]'
                              : 'bg-[#f0ece0] text-[#713600]'
                          }`}
                        >
                          {tsp === 0 ? 'None' : `+${tsp} tsp`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-2 p-3 rounded-2xl bg-[#f5f2e0] text-center">
                    <div>
                      <p className="text-[10px] font-bold uppercase text-[#713600]">Calories</p>
                      <p className="font-display font-bold text-base text-[#38240d]">
                        {Math.round(selectedFood.calories * previewMult + extraGheeTsp * 45)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase text-[#713600]">Protein</p>
                      <p className="font-display font-bold text-base text-[#713600]">
                        {(selectedFood.proteinG * previewMult).toFixed(1)}g
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase text-[#c05800]">Carbs</p>
                      <p className="font-display font-bold text-base text-[#c05800]">
                        {(selectedFood.carbsG * previewMult).toFixed(1)}g
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase text-[#5d4037]">Fat</p>
                      <p className="font-display font-bold text-base text-[#5d4037]">
                        {(selectedFood.fatG * previewMult + extraGheeTsp * 5).toFixed(1)}g
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={handleSaveManual}
                    disabled={saving}
                    className="w-full py-3 rounded-full bg-[#c05800] text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-md cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>{saving ? 'Saving...' : `Add to ${mealSlot}`}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {foods.map((food) => (
                    <button
                      key={food.id}
                      onClick={() => handleSelectFood(food)}
                      className="w-full text-left p-3.5 rounded-2xl bg-white border border-[#e8e4d0]/80 hover:border-[#c05800] flex items-center justify-between transition-all cursor-pointer"
                    >
                      <div>
                        <p className="font-semibold text-sm text-[#38240d]">{food.name}</p>
                        <p className="text-xs text-[#a08a6a]">
                          {food.servingSize} {food.servingUnit} ({food.weightGrams}g) • P: {food.proteinG}g • C:{' '}
                          {food.carbsG}g • F: {food.fatG}g
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-bold text-[#c05800] bg-[#fff3e0] px-2.5 py-1 rounded-full">
                          {food.calories} kcal
                        </span>
                        <Plus className="w-4 h-4 text-[#a08a6a]" />
                      </div>
                    </button>
                  ))}
                  {foods.length === 0 && query.trim().length > 0 && (
                    <div className="p-4 rounded-2xl bg-[#FFF7ED] border border-[#FED7AA] text-center space-y-2.5">
                      <p className="text-xs font-semibold text-[#713600]">
                        &ldquo;{query}&rdquo; not found in the list?
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setDescribeText(query);
                          setDescribeResult(null);
                          setMode('describe');
                        }}
                        className="w-full py-2.5 px-4 rounded-full bg-[#B45309] text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm cursor-pointer tactile-press-sm"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Describe &ldquo;{query}&rdquo; to AI</span>
                      </button>
                    </div>
                  )}
                  {/* Add Custom Food Button */}
                  <button
                    onClick={() => setShowCustomFood(true)}
                    className="w-full text-left p-3.5 rounded-2xl bg-[#f5f2e0] border-2 border-dashed border-[#c05800] flex items-center justify-center gap-2 transition-all cursor-pointer hover:border-[#a04800]"
                  >
                    <PlusCircle className="w-4 h-4 text-[#c05800]" />
                    <span className="font-semibold text-sm text-[#c05800]">Add Custom Food</span>
                  </button>
                </div>
              )}
            </>
          ) : mode === 'describe' ? (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-[#FAF8F5] border border-[#E7E3D8] space-y-3">
                <div>
                  <p className="font-semibold text-sm text-[#1C1917] flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-[#B45309]" />
                    Describe Any Meal, Sabzi, Rice, or Junk Food
                  </p>
                  <p className="text-xs text-[#8C827A] mt-0.5">
                    AI calculates calories, macros, digestion time, and what to do after eating it.
                  </p>
                </div>
                <textarea
                  rows={2}
                  value={describeText}
                  onChange={(e) => setDescribeText(e.target.value)}
                  placeholder="e.g. 1 masala dosa with sambar, OR 2 slices veg pizza and cold drink, OR bhindi sabzi with 2 rotis"
                  className="tactile-input w-full p-3 text-sm"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDescribeFood(false)}
                    disabled={!describeText.trim() || describing}
                    className="flex-1 py-2.5 px-4 rounded-full bg-[#B45309] text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer tactile-press-sm"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{describing ? 'Analyzing with AI...' : describeResult ? 'Research Again' : 'Analyze with AI'}</span>
                  </button>
                  {describeResult && (
                    <button
                      type="button"
                      onClick={() => setDescribeResult(null)}
                      className="px-3 py-2.5 rounded-full bg-white border border-[#E7E3D8] text-xs font-semibold text-[#78716C] cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {describeResult && (
                <div className="space-y-3 animate-fade-in">
                  <div className="flex items-center justify-between px-1">
                    <h3 className="font-bold text-sm text-[#1C1917]">{describeResult.dishTitle}</h3>
                    <span
                      className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                        describeResult.digestionInfo.heavinessLevel === 'Heavy / Junk'
                          ? 'bg-[#FEE2E2] text-[#DC2626]'
                          : describeResult.digestionInfo.heavinessLevel === 'Moderate'
                            ? 'bg-[#FEF3C7] text-[#B45309]'
                            : 'bg-[#DCFCE7] text-[#15803D]'
                      }`}
                    >
                      {describeResult.digestionInfo.heavinessLevel}
                    </span>
                  </div>

                  {/* Parsed Items */}
                  <div className="space-y-2">
                    {describeResult.items.map((it, idx) => (
                      <div
                        key={it.tempId || idx}
                        className="p-3 rounded-2xl bg-white border border-[#E7E3D8] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-sm text-[#1C1917] truncate">{it.name}</p>
                          <p className="text-xs text-[#8C827A]">
                            {it.quantity} {it.unit} ({it.weightGrams}g) • P: {it.proteinG}g • C: {it.carbsG}g • F: {it.fatG}g
                          </p>
                          {it.cookingNotes && (
                            <p className="text-[11px] text-[#B45309] mt-0.5">{it.cookingNotes}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-bold text-[#B45309] bg-[#FFF7ED] px-2.5 py-1 rounded-full">
                            {it.calories} kcal
                          </span>
                          {describeResult.items.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setDescribeResult((prev) =>
                                  prev ? { ...prev, items: prev.items.filter((_, i) => i !== idx) } : null
                                )
                              }
                              className="text-xs text-[#DC2626] font-semibold cursor-pointer"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Interactive AI Accuracy Questions */}
                  {describeResult.clarifyingQuestions && describeResult.clarifyingQuestions.length > 0 && (
                    <div className="p-3.5 rounded-2xl bg-[#FAF8F5] border border-[#E7E3D8] space-y-2.5">
                      <p className="text-xs font-bold text-[#1C1917] flex items-center gap-1.5">
                        <HelpCircle className="w-3.5 h-3.5 text-[#B45309]" />
                        Answer for Higher Accuracy (Optional):
                      </p>
                      {describeResult.clarifyingQuestions.map((cq) => (
                        <div key={cq.id} className="space-y-1.5">
                          <p className="text-[11px] font-semibold text-[#78716C]">{cq.question}</p>
                          <div className="flex flex-wrap gap-1.5">
                            {cq.options.map((opt) => {
                              const selected = clarifyingAnswers[cq.id] === opt;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() =>
                                    setClarifyingAnswers((prev) => ({
                                      ...prev,
                                      [cq.id]: selected ? '' : opt,
                                    }))
                                  }
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                                    selected
                                      ? 'bg-[#B45309] text-white shadow-xs'
                                      : 'bg-white border border-[#E7E3D8] text-[#1C1917] hover:border-[#B45309]/50'
                                  }`}
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                      <input
                        type="text"
                        value={extraAccuracyNote}
                        onChange={(e) => setExtraAccuracyNote(e.target.value)}
                        placeholder="Any extra detail? (e.g. half bowl, extra cheese, no butter)"
                        className="tactile-input w-full px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => handleDescribeFood(true)}
                        disabled={describing || (Object.values(clarifyingAnswers).every((v) => !v) && !extraAccuracyNote.trim())}
                        className="w-full py-2 rounded-full bg-[#B45309]/10 hover:bg-[#B45309]/20 text-[#B45309] text-xs font-bold transition-colors cursor-pointer disabled:opacity-40"
                      >
                        {describing ? 'Refining…' : 'Refine Accuracy with My Answers'}
                      </button>
                    </div>
                  )}

                  {/* Digestion Time Card */}
                  <div className="p-3.5 rounded-2xl bg-[#FFF7ED] border border-[#FED7AA] space-y-1">
                    <p className="text-xs font-bold text-[#9A3412] flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" />
                      Digestion Time: {describeResult.digestionInfo.digestionTime}
                    </p>
                    <p className="text-xs text-[#7C2D12] leading-relaxed">
                      {describeResult.digestionInfo.gutNotes}
                    </p>
                  </div>

                  {/* What to do to maintain after eating */}
                  <div className="p-3.5 rounded-2xl bg-[#F0FDF4] border border-[#BBF7D0] space-y-1.5">
                    <p className="text-xs font-bold text-[#166534] flex items-center gap-1.5">
                      <Droplets className="w-3.5 h-3.5" />
                      How to Maintain &amp; Balance After Eating This:
                    </p>
                    <p className="text-xs text-[#14532D]">• <strong>Hydration:</strong> {describeResult.recoveryPlan.hydrationTip}</p>
                    <p className="text-xs text-[#14532D]">• <strong>Next Meal:</strong> {describeResult.recoveryPlan.nextMealTip}</p>
                    <p className="text-xs text-[#14532D]">• <strong>Activity:</strong> {describeResult.recoveryPlan.activityTip}</p>
                    <p className="text-[11px] font-semibold text-[#15803D] pt-1">
                      {describeResult.recoveryPlan.balanceSummary}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-white border border-[#e8e4d0] space-y-3">
                <p className="text-xs text-[#a08a6a]">
                  Tap the mic and say something like:{' '}
                  <strong className="text-[#38240d]">
                    &ldquo;I ate two rotis, one bowl of dal and 100 grams of paneer&rdquo;
                  </strong>
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleStartVoice}
                    className={`px-4 py-2.5 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                      listening ? 'bg-[#dc2626] text-white animate-pulse' : 'bg-[#c05800] text-white'
                    }`}
                  >
                    {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    <span>{listening ? 'Listening...' : 'Speak Meal'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleParseVoice}
                    disabled={!transcript.trim() || saving}
                    className="px-4 py-2.5 rounded-full bg-[#38240d] text-white text-xs font-semibold cursor-pointer"
                  >
                    Parse Meal
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  placeholder="Or type: I ate two rotis, one bowl of dal and 100 grams of paneer"
                  className="tactile-input w-full p-3 text-sm"
                />
              </div>

              {voiceQuestions.length > 0 && (
                <div className="p-3 rounded-2xl bg-[#fff3e0] text-[#a04800] text-xs space-y-1">
                  <p className="font-bold">Quick Clarifications:</p>
                  {voiceQuestions.map((q, i) => (
                    <p key={i}>• {q}</p>
                  ))}
                </div>
              )}

              {voiceItems.length > 0 && (
                <div className="space-y-2">
                  {voiceItems.map((it, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-2xl bg-white border border-[#e8e4d0] flex items-center justify-between gap-2"
                    >
                      <div>
                        <p className="font-semibold text-sm text-[#38240d]">{it.name}</p>
                        <p className="text-xs text-[#a08a6a]">
                          {it.quantity} {it.unit} ({it.weightGrams}g) • P: {it.proteinG}g
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[#c05800]">{it.calories} kcal</span>
                        <button
                          onClick={() => setVoiceItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-xs text-[#dc2626] font-semibold cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                  <button
                    onClick={handleSaveVoiceItems}
                    disabled={saving}
                    className="w-full py-3 rounded-full bg-[#713600] text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>Confirm & Log {voiceItems.length} Items</span>
                  </button>
                </div>
              )}

              {/* Meal Summary */}
              {mealItems.length > 0 && (
                <div className="pt-4 border-t border-[#e8e4d0]">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="font-semibold text-sm text-[#38240d] flex items-center gap-2">
                      <Calculator className="w-4 h-4 text-[#c05800]" />
                      Meal Summary ({mealItems.length} items)
                    </h3>
                    <button
                      onClick={handleClearMeal}
                      className="text-xs text-[#dc2626] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear All
                    </button>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                    {mealItems.map((item, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-2xl bg-white border border-[#e8e4d0] flex items-center justify-between gap-2"
                      >
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold text-sm truncate text-[#38240d]">{item.food.name}</p>
                          <p className="text-xs text-[#a08a6a]">
                            {item.quantity} {item.unit} ({item.weightGrams}g) • P: {item.proteinG}g • C: {item.carbsG}g • F: {item.fatG}g
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-bold text-[#c05800] bg-[#fff3e0] px-2.5 py-1 rounded-full">
                            {item.calories} kcal
                          </span>
                          <button
                            onClick={() => handleRemoveMealItem(idx)}
                            className="text-xs text-[#dc2626] font-semibold cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="p-3 rounded-2xl bg-[#f5f2e0] border border-[#e8e4d0]">
                    <div className="grid grid-cols-4 gap-2 text-center mb-2">
                      <div>
                        <p className="text-[10px] font-bold uppercase text-[#713600]">Total Calories</p>
                        <p className="font-display font-bold text-lg text-[#38240d]">
                          {mealItems.reduce((s, i) => s + i.calories, 0)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-[#713600]">Total Protein</p>
                        <p className="font-display font-bold text-lg text-[#713600]">
                          {mealItems.reduce((s, i) => s + i.proteinG, 0).toFixed(1)}g
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-[#c05800]">Total Carbs</p>
                        <p className="font-display font-bold text-lg text-[#c05800]">
                          {mealItems.reduce((s, i) => s + i.carbsG, 0).toFixed(1)}g
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-[#5d4037]">Total Fat</p>
                        <p className="font-display font-bold text-lg text-[#5d4037]">
                          {mealItems.reduce((s, i) => s + i.fatG, 0).toFixed(1)}g
                        </p>
                      </div>
                    </div>
                    <div className="text-center text-xs text-[#a08a6a]">
                      Total weight: {mealItems.reduce((s, i) => s + i.weightGrams, 0)}g • Oil/Ghee: {mealItems.reduce((s, i) => s + i.oilGheeGrams, 0).toFixed(1)}g
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer for Describe AI Confirm & Log (OK) Button */}
        {mode === 'describe' && describeResult && (
          <div className="px-6 py-3.5 border-t border-[#F1EFEA] bg-white shrink-0 space-y-2">
            {error && (
              <div className="p-2.5 rounded-xl bg-[#fee2e2] text-[#dc2626] text-xs font-semibold text-center">
                {error}
              </div>
            )}
            <button
              type="button"
              onClick={handleSaveDescribedItems}
              disabled={saving || describeResult.items.length === 0}
              className="w-full py-3.5 rounded-2xl bg-[#1C1917] hover:bg-[#38240d] text-white font-bold text-sm flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-50 tactile-press-sm"
            >
              <Check className="w-4 h-4" />
              <span>{saving ? 'Logging to Diary…' : `OK • Confirm & Log to ${mealSlot}`}</span>
            </button>
          </div>
        )}
      </div>
    </div>

    <AddCustomFoodModal
      open={showCustomFood}
      onClose={() => setShowCustomFood(false)}
      onFoodCreated={handleCustomFoodCreated}
      mealItems={mealItems}
    />
  </>
  );
}