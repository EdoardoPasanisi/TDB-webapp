// FILE: app/services/pensione/PensioneClient.tsx
'use client';

import { PensioneBookingForm } from '@/components/services/pensione/PensioneBookingForm';
import { BookingSuccessScreen, LIBRETTO_REMINDER } from '@/components/services/BookingSuccessScreen';
import { usePensioneBooking } from '@/lib/services/pensione/hooks/usePensioneBooking';

export default function PensioneClient() {
  const {
    loading,
    saving,
    error,
    blockedMessage,
    blockedAccommodationKeys,
    missingRequiredFields,
    missingPetFields,
    dogs,
    isSingleDog,
    effectiveSelectedDogIds,
    startDate,
    endDate,
    arrivalTime,
    departureTime,
    taxiOption,
    taxiDistanceBand,
    taxiDistance,
    taxiServiceAddress,
    showTaxiServiceAddressEditor,
    notes,
    perDogForm,
    accommodationCatalog,
    daysCount,
    pricing,
    setStartDate,
    setEndDate,
    setArrivalTime,
    setDepartureTime,
    setTaxiOption,
    updateTaxiServiceAddressField,
    setNotes,
    toggleDogSelection,
    isCompany,
    guestDogs,
    addGuestDog,
    removeGuestDog,
    updateGuestDog,
    updatePerDogField,
    editingBookingId,
    handleCancelEdit,
    handleRequiredProfileSaved,
    submit,
    bookingSuccessOpen,
    dismissBookingSuccess,
  } = usePensioneBooking();

  if (loading) {
    return (
      <main className="ui-page min-h-screen flex items-center justify-center">
        <p className="ui-muted">Caricamento...</p>
      </main>
    );
  }

  return (
    <>
      <PensioneBookingForm
      title={`Prenotazione pensione${editingBookingId ? ' (modifica)' : ''}`}
      error={error}
      blockedMessage={blockedMessage}
      blockedAccommodationKeys={blockedAccommodationKeys}
      missingRequiredFields={missingRequiredFields}
      missingPetFields={missingPetFields}
      saving={saving}
      dogs={dogs}
      isSingleDog={isSingleDog}
      selectedDogIds={effectiveSelectedDogIds}
      startDate={startDate}
      endDate={endDate}
      arrivalTime={arrivalTime}
      departureTime={departureTime}
      taxiOption={taxiOption}
      taxiDistanceBand={taxiDistanceBand}
      taxiDistance={taxiDistance}
      taxiServiceAddress={taxiServiceAddress}
      showTaxiServiceAddressEditor={showTaxiServiceAddressEditor}
      notes={notes}
      perDogForm={perDogForm}
      accommodationCatalog={accommodationCatalog}
      daysCount={daysCount}
      pricing={pricing}
      onToggleDog={toggleDogSelection}
      guestDogsEditor={
        isCompany
          ? { guests: guestDogs, onAdd: addGuestDog, onRemove: removeGuestDog, onUpdate: updateGuestDog }
          : null
      }
      onChangeStartDate={setStartDate}
      onChangeEndDate={setEndDate}
      onChangeArrivalTime={setArrivalTime}
      onChangeDepartureTime={setDepartureTime}
      onChangeTaxiOption={setTaxiOption}
      onChangeTaxiServiceAddressField={updateTaxiServiceAddressField}
      onChangeNotes={setNotes}
      onUpdatePerDogField={updatePerDogField}
      onCancelEdit={handleCancelEdit}
      onCompleteRequiredProfile={handleRequiredProfileSaved}
      onSubmit={submit}
      showCancelEdit={!!editingBookingId}
      />

      <BookingSuccessScreen
        open={bookingSuccessOpen}
        onClose={dismissBookingSuccess}
        reminder={isCompany ? undefined : LIBRETTO_REMINDER}
      />
    </>
  );
}
